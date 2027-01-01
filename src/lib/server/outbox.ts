/**
 * Messages you asked to send, now or later. Each is written down before Beeper hears of it, and
 * is never handed over again once it may have gone: Beeper has no way to ignore a repeat. A
 * scheduled one is tried again only while it certainly has not gone and is not yet late.
 * See docs/MESSAGES.md and docs/SCHEDULING.md.
 */
import { and, asc, count, desc, eq, gt, inArray, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { displayName } from '../contact.ts';
import type { InboxPage, Outgoing } from '../inbox.ts';
import { MAX_FILE } from '../files.ts';
import { general } from '../general.ts';
import { closedBySending, sendTime, SOONEST } from '../rules.ts';
import { oggOpusSeconds, VOICE_SEND_TYPE, VOICE_TYPE, type VoiceDetails } from '../voice.ts';
import { supportsReactions, supportsReplies } from '../channels.ts';
import { activeBackend } from './backend/active.ts';
import { SendError, type MessageReader, type MessageSender } from './backend/index.ts';
import {
	addressOf,
	badTitle,
	lacking,
	NEW_CHAT,
	ownerOf,
	strangerAddress,
	type Address,
	type Stranger
} from '../newChat.ts';
import { savedPeople } from './findPeople.ts';
import type { Channel, Person } from '../types.ts';
import { emitAutomationEvent } from './automations/events.ts';
import { channelOn } from './channels.ts';
import type { Db } from './db/index.ts';
import { expireDraftsForConversation } from './drafts.ts';
import {
	channelIdentity,
	chatStart,
	conversation,
	message,
	outbox,
	outboxFile,
	participant,
	person,
	task
} from './db/schema.ts';
import { sendAllowed } from './live.ts';
import { personSchema, taskSchema } from './records.ts';

/** Networks may suspend an account that sends too much, so a runaway is stopped early. */
export const PER_MINUTE = 10;
/** After this long without an answer, say it is unknown instead of still sending. */
const GIVE_UP = 2 * 60_000;
/** A scheduled message later than this is not sent without asking you. */
export const LATE = 15 * 60_000;
const RETRY = 30_000;
const YEAR = 366 * 86_400_000;

type Row = typeof outbox.$inferSelect;

/** Sending needs its own token and YAP_ALLOW_SEND=1 (env fallback), and never happens in practice mode. */
export const sendingOn = () => sendAllowed(process.env);

/** What sends for an owner: only where they have switched sending on. */
export async function senderFor(db: Db, ownerId: string): Promise<MessageSender | undefined> {
	try {
		return await (await activeBackend(db, ownerId)).sender(db, ownerId);
	} catch {
		return undefined;
	}
}

export async function canSend(db: Db, ownerId: string): Promise<boolean> {
	return !!(await senderFor(db, ownerId));
}

const one = (ownerId: string, id: string) => and(eq(outbox.ownerId, ownerId), eq(outbox.id, id));

const shape = (row: Row): Outgoing => ({
	id: row.id,
	conversationId: row.conversationId,
	text: row.text,
	...(row.file && { file: row.file }),
	...(row.replyToId && { replyToId: row.replyToId }),
	at: row.handedAt ?? row.createdAt,
	// Cancelled ones are never asked for.
	state: row.state as Outgoing['state'],
	...(row.wantedAt && { wantedAt: row.wantedAt }),
	...(row.sendAt && { sendAt: row.sendAt }),
	...(row.messageId && { messageId: row.messageId }),
	...(row.problem && { problem: row.problem })
});

async function set(db: Db, ownerId: string, id: string, values: Partial<Row>, now: Date) {
	const [row] = await db
		.update(outbox)
		.set({ ...values, updatedAt: now })
		.where(one(ownerId, id))
		.returning();
	return shape(row);
}

export class Refused extends Error {}

/** Nothing is sent on a channel that is switched off, whoever or whatever asks. */
async function mustBeOn(db: Db, ownerId: string, channel: string) {
	if (!(await channelOn(db, ownerId, channel))) {
		throw new Refused(`${channel} is paused. Turn it on in Settings to send there.`);
	}
}

const ELSEWHERE = 'That chat is from a source that is not connected now.';

/** A chat stored from another source must never be handed to this one. */
const canReach = (sender: MessageSender, accountId: string) => sender.owns?.(accountId) ?? true;

function mustReach(sender: MessageSender, accountId: string) {
	if (!canReach(sender, accountId)) throw new Refused(ELSEWHERE);
}

const read = async (db: Db, ownerId: string, id: string) =>
	(await db.select().from(outbox).where(one(ownerId, id)))[0];

async function chatOf(db: Db, ownerId: string, conversationId: string) {
	const [chat] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, conversationId)));
	if (!chat || chat.accountId === 'practice') throw new Refused('No such conversation.');
	return chat;
}

/** The contacts linked to a one-to-one chat. */
export async function contactsOf(db: Db, ownerId: string, chat: typeof conversation.$inferSelect) {
	if (chat.kind !== 'direct') return [];
	const rows = await db
		.select({ data: person.data })
		.from(participant)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId),
				eq(channelIdentity.confirmed, true)
			)
		)
		.innerJoin(
			person,
			and(eq(person.ownerId, participant.ownerId), eq(person.id, channelIdentity.contactId))
		)
		.where(and(eq(participant.ownerId, ownerId), eq(participant.conversationId, chat.id)));
	return rows.map((r) => personSchema.parse(r.data));
}

const busy = async (db: Db, ownerId: string, now: Date) => {
	const since = sql`${new Date(now.getTime() - 60_000).toISOString()}::timestamptz`;
	// A chat that was made has its first message counted below; one that may not have been, here.
	const [made] = await db
		.select({ n: count() })
		.from(chatStart)
		.where(
			and(
				eq(chatStart.ownerId, ownerId),
				ne(chatStart.state, 'created'),
				gt(chatStart.createdAt, since)
			)
		);
	const [recent] = await db
		.select({ n: count() })
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				notInArray(outbox.state, ['scheduled', 'held', 'cancelled']),
				gt(sql`coalesce(${outbox.handedAt}, ${outbox.createdAt})`, since)
			)
		);
	return recent.n + made.n >= PER_MINUTE;
};

const TOO_MANY = 'That is a lot at once. Wait a minute, then send again.';

const fileOf = (ownerId: string, id: string) =>
	and(eq(outboxFile.ownerId, ownerId), eq(outboxFile.id, id));

/** Keeps a file you chose, before anything is asked of Beeper. A repeat changes nothing. */
export async function keepFile(
	db: Db,
	ownerId: string,
	id: string,
	file: { name: string; mimeType: string; data: Uint8Array },
	now = new Date()
) {
	if (!file.data.length) throw new Refused('That file is empty.');
	if (file.data.length > MAX_FILE) throw new Refused('That file is too big to send from here.');
	await db
		.insert(outboxFile)
		.values({ ownerId, id, ...file, createdAt: now })
		.onConflictDoNothing();
}

export async function keptFile(db: Db, ownerId: string, id: string) {
	return (await db.select().from(outboxFile).where(fileOf(ownerId, id)))[0];
}

/** What to write on the message about the file already kept for it. */
async function describe(db: Db, ownerId: string, id: string) {
	const [found] = await db
		.select({
			name: outboxFile.name,
			mimeType: outboxFile.mimeType,
			bytes: sql<number>`octet_length(${outboxFile.data})`.mapWith(Number)
		})
		.from(outboxFile)
		.where(fileOf(ownerId, id));
	if (!found) throw new Refused('The file did not arrive. Attach it again.');
	return found;
}

/** What goes on a voice message. The length is read from the audio, not taken from the screen. */
async function describeVoice(
	db: Db,
	ownerId: string,
	id: string,
	chat: typeof conversation.$inferSelect,
	{ text, voice }: { text: string; voice: Voice }
) {
	if (text) throw new Refused('A voice message goes on its own, without words.');
	if (!chat.voiceSeconds) {
		throw new Refused(`${chat.channel} cannot take a voice message from here.`);
	}
	const found = await describe(db, ownerId, id);
	const kept = await keptFile(db, ownerId, id);
	const seconds = found.mimeType === VOICE_TYPE ? oggOpusSeconds(kept.data) : undefined;
	if (!seconds) throw new Refused('That is not a recording that can go as a voice message.');
	// A second over is the recorder stopping late.
	if (seconds > chat.voiceSeconds + 1) throw new Refused('That recording is too long.');
	return { ...found, voice: { seconds, waveform: voice.waveform } };
}

type Voice = Pick<VoiceDetails, 'waveform'>;

async function upload(db: Db, row: Row, beeper: MessageSender) {
	const kept = await keptFile(db, row.ownerId, row.id);
	// Never the words without the file they went with.
	if (!kept) throw new SendError('The file is no longer here.', true);
	const { name, mimeType, data } = kept;
	const voice = row.file?.voice;
	const type = voice ? VOICE_SEND_TYPE : mimeType;
	const uploadID = await beeper.upload({ name, mimeType: type, data });
	return { uploadID, fileName: name, mimeType: type, ...(voice && { voice }) };
}

/**
 * Throws away copies no longer needed, a day after: gone, cancelled or cleared, or chosen and
 * never sent. Anything still waiting, or that did not go, keeps its file.
 */
export async function purgeFiles(db: Db, now = new Date()) {
	const before = new Date(now.getTime() - 86_400_000).toISOString();
	await db.execute(sql`delete from outbox_file f where f.created_at < ${before}::timestamptz
		and not exists (select 1 from outbox o where o.owner_id = f.owner_id and o.id = f.id
			and ((o.state in ('scheduled', 'held', 'sending'))
				or (o.state in ('failed', 'unknown') and not o.cleared)
				or o.updated_at >= ${before}::timestamptz))`);
}

/** Hands a row already marked 'sending' to Beeper, and records what came of it. */
async function deliver(db: Db, row: Row, chatId: string, beeper: MessageSender, now: Date) {
	try {
		const attached = row.file ? await upload(db, row, beeper) : undefined;
		const taken = await beeper.send(chatId, row.text, attached, row.replyToId ?? undefined, row.id);
		const sent = await set(db, row.ownerId, row.id, { ...taken, problem: null }, now);
		void expireDraftsForConversation(db, row.ownerId, row.conversationId);
		emitAutomationEvent(db, {
			kind: 'message.sent',
			ownerId: row.ownerId,
			conversationId: row.conversationId,
			message: {
				id: taken.pendingId || row.id,
				at: now,
				fromMe: true,
				reaction: false,
				channel: '',
				hasAttachments: !!row.file
			}
		});
		return {
			sent,
			certainlyNot: false
		};
	} catch (error) {
		const sure = error instanceof SendError && error.notSent;
		const problem = error instanceof SendError ? error.message : 'Something went wrong.';
		const state = sure ? 'failed' : 'unknown';
		return {
			sent: await set(db, row.ownerId, row.id, { state, problem }, now),
			certainlyNot: sure
		};
	}
}

/**
 * A reply must answer a message stored in this same chat, on a channel that quotes. Anything
 * else is refused rather than sent as a plain message the person did not ask for.
 */
async function replyOk(
	db: Db,
	ownerId: string,
	chat: typeof conversation.$inferSelect,
	replyToId: string | undefined
) {
	if (!replyToId) return null;
	if (!supportsReplies(chat.channel)) {
		throw new Refused(`${chat.channel} cannot quote a message.`);
	}
	const [found] = await db
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, chat.id),
				eq(message.id, replyToId)
			)
		);
	if (!found) throw new Refused('The message you are answering is not here any more.');
	return replyToId;
}

/**
 * Refuses automated or MCP sends to direct conversations whose linked contact is marked
 * `doNotContact` or archived.
 */
export async function ensureAutomatedRecipientAllowed(
	db: Db,
	ownerId: string,
	conversationId: string
) {
	const chat = await chatOf(db, ownerId, conversationId);
	const contacts = await contactsOf(db, ownerId, chat);
	if (contacts.some((c) => c.doNotContact)) {
		throw new Refused('That contact is marked do not contact.');
	}
	if (contacts.some((c) => c.archivedAt)) {
		throw new Refused('That contact is archived.');
	}
	return chat;
}

/**
 * Sends one message (from your tap, a scoped `messages:send` MCP agent, or an enabled YAML rule).
 * `id` makes a duplicate request idempotent so the same send arriving twice goes once.
 */
export async function sendMessage(
	db: Db,
	ownerId: string,
	{
		id,
		conversationId,
		text,
		file,
		voice,
		replyToId
	}: {
		id: string;
		conversationId: string;
		text: string;
		file?: boolean;
		/** The file is a recording, to go as a voice message. */
		voice?: Voice;
		replyToId?: string;
	},
	beeper: MessageSender,
	now = new Date()
): Promise<Outgoing> {
	const chat = await chatOf(db, ownerId, conversationId);
	const had = await read(db, ownerId, id);
	if (had) return shape(had);
	mustReach(beeper, chat.accountId);
	await mustBeOn(db, ownerId, chat.channel);
	if (await busy(db, ownerId, now)) throw new Refused(TOO_MANY);
	const replying = await replyOk(db, ownerId, chat, replyToId);
	const attached = voice
		? await describeVoice(db, ownerId, id, chat, { text, voice })
		: file
			? await describe(db, ownerId, id)
			: null;

	const [added] = await db
		.insert(outbox)
		.values({
			ownerId,
			id,
			conversationId,
			text,
			file: attached,
			replyToId: replying,
			state: 'sending',
			handedAt: now,
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoNothing()
		.returning();
	// The other copy of this tap got there first, and it does the sending.
	if (!added) return shape(await read(db, ownerId, id));
	return (await deliver(db, added, chat.chatId, beeper, now)).sent;
}

export type Started = {
	/** The chat to show: the one made, or the one that was there already. */
	conversationId?: string;
	/** There was a one-to-one chat already, so nothing was made or sent. */
	existing?: boolean;
	sent?: Outgoing;
	/** Why your message has not gone. */
	refused?: string;
	/** The chat was made but cannot be shown yet: the same tap again sends the message. */
	made?: boolean;
	/** The chat may have been made, so it is not to be tried again. */
	unsure?: boolean;
	/** This tap certainly made no chat, so a screen holding its choice may let go. */
	none?: boolean;
};

const MAYBE = 'It may have been made. Check the app for that network before trying again.';

/** Whether there is any one-to-one chat with this contact. */
export async function hasDirectChat(db: Db, ownerId: string, personId: string) {
	const found = await db
		.select({ id: conversation.id })
		.from(conversation)
		.innerJoin(
			participant,
			and(
				eq(participant.ownerId, conversation.ownerId),
				eq(participant.conversationId, conversation.id)
			)
		)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId),
				eq(channelIdentity.confirmed, true),
				eq(channelIdentity.contactId, personId)
			)
		)
		.where(and(eq(conversation.ownerId, ownerId), eq(conversation.kind, 'direct')))
		.limit(1);
	return found.length > 0;
}

/** The one-to-one chat already held with this contact on this channel, if there is one. */
export async function directChat(
	db: Db,
	ownerId: string,
	personId: string,
	channel: string,
	sender: MessageSender
) {
	const rows = await db
		.select({ id: conversation.id, accountId: conversation.accountId })
		.from(conversation)
		.innerJoin(
			participant,
			and(
				eq(participant.ownerId, conversation.ownerId),
				eq(participant.conversationId, conversation.id)
			)
		)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId),
				eq(channelIdentity.confirmed, true),
				eq(channelIdentity.contactId, personId)
			)
		)
		.where(
			and(
				eq(conversation.ownerId, ownerId),
				eq(conversation.kind, 'direct'),
				eq(conversation.channel, channel)
			)
		)
		.orderBy(sql`${conversation.lastMessageAt} desc nulls last`);
	return rows.find((r) => r.accountId !== 'practice' && canReach(sender, r.accountId));
}

/** The one-to-one chat already held on this channel with someone who is not a saved contact. */
export async function directChatWith(
	db: Db,
	ownerId: string,
	channel: string,
	address: Address,
	sender: MessageSender
) {
	const rows = await db
		.select({ id: conversation.id, accountId: conversation.accountId })
		.from(conversation)
		.innerJoin(
			participant,
			and(
				eq(participant.ownerId, conversation.ownerId),
				eq(participant.conversationId, conversation.id)
			)
		)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId),
				eq(channelIdentity.channel, channel),
				eq(channelIdentity.normalised, address.phone ?? address.username!.toLowerCase())
			)
		)
		.where(
			and(
				eq(conversation.ownerId, ownerId),
				eq(conversation.kind, 'direct'),
				eq(conversation.channel, channel)
			)
		)
		.orderBy(sql`${conversation.lastMessageAt} desc nulls last`);
	return rows.find((r) => r.accountId !== 'practice' && canReach(sender, r.accountId));
}

/**
 * Makes a chat and sends your first message in it. Called only for your own tap on Send: no agent
 * or automation reaches this. A one-to-one chat already held is shown instead. The source is asked
 * to make a chat at most once for one `id`. `bringIn` reads the new chat into the history.
 */
export async function startChat(
	db: Db,
	ownerId: string,
	asked: {
		id: string;
		accountId: string;
		/** Saved contacts. */
		personIds: string[];
		/** Anyone else, found on the network or typed. One who is a saved contact is treated as one. */
		others?: Stranger[];
		title: string;
		text: string;
	},
	sender: MessageSender,
	reader: Pick<MessageReader, 'accounts'>,
	bringIn: (chatId: string, accountId: string, personId?: string) => Promise<string | undefined>,
	now = new Date()
): Promise<Started> {
	const { id, accountId, personIds, text } = asked;
	const mine = and(eq(chatStart.ownerId, ownerId), eq(chatStart.id, id));

	/** Who is meant on this channel, and how the network finds each. */
	const recipients = async (channel: Channel) => {
		const rows = await db
			.select()
			.from(person)
			.where(and(eq(person.ownerId, ownerId), inArray(person.id, personIds)));
		const people = personIds.flatMap((wanted) =>
			rows.filter((r) => r.id === wanted).map((r) => personSchema.parse(r.data))
		);
		const missing = people.length !== new Set(personIds).size;
		const others = asked.others ?? [];
		const saved = others.length ? await savedPeople(db, ownerId) : [];
		const strangers: { name: string; address?: Address }[] = [];
		const keys = new Set<string>();
		for (const other of others) {
			const address = strangerAddress(channel, other);
			const found = address && ownerOf(saved, address, channel);
			// Someone in the contacts is that contact, so every mark on them applies.
			if (found) {
				if (!people.some((p) => p.id === found.id)) people.push(found);
				continue;
			}
			const key = address && (address.phone ?? address.username!.toLowerCase());
			if (key && keys.has(key)) continue;
			if (key) keys.add(key);
			strangers.push({ name: other.name, address });
		}
		return { people, strangers, missing, group: people.length + strangers.length > 1 };
	};
	const channelOf = async (from: string) =>
		(await reader.accounts()).find((a) => a.accountId === from)?.channel;

	/** The chat is made; the first message has not been handed over. */
	const finish = async (chatId: string, from: string, only?: string): Promise<Started> => {
		const conversationId = await bringIn(chatId, from, only);
		if (!conversationId) {
			const refused = 'The chat was made, but your message has not gone. Send again.';
			return { made: true, refused };
		}
		try {
			const sent = await sendMessage(db, ownerId, { id, conversationId, text }, sender, now);
			return { conversationId, sent };
		} catch (error) {
			if (!(error instanceof Refused)) throw error;
			return { conversationId, refused: `The chat was made. ${error.message}` };
		}
	};

	/** What an earlier copy of this tap came to. */
	const earlier = async (had: typeof chatStart.$inferSelect): Promise<Started> => {
		if (had.state === 'failed') return { none: true, refused: had.problem ?? 'No chat was made.' };
		if (had.state !== 'created') return { unsure: true, refused: had.problem ?? MAYBE };
		const gone = await read(db, ownerId, id);
		if (gone) return { conversationId: gone.conversationId, sent: shape(gone) };
		// Nothing goes if anyone has been marked since.
		const channel = await channelOf(had.accountId);
		if (!channel) throw new Refused(ELSEWHERE);
		const { people, strangers } = await recipients(channel);
		mustBeWanted(people);
		return finish(
			had.chatId!,
			had.accountId,
			people.length === 1 && !strangers.length ? people[0].id : undefined
		);
	};

	const [had] = await db.select().from(chatStart).where(mine);
	if (had) return earlier(had);

	if (!personIds.length && !asked.others?.length) throw new Refused('Pick someone to write to.');
	const account = (await reader.accounts()).find((a) => a.accountId === accountId);
	if (!account) throw new Refused(ELSEWHERE);
	const { channel } = account;
	const { people, strangers, missing, group } = await recipients(channel);
	if (missing) throw new Refused('Pick saved contacts.');
	mustBeWanted(people);
	if (!text.trim()) throw new Refused('Write the first message.');
	const why =
		lacking(channel, [
			...people.map((who) => ({ name: displayName(who), address: addressOf(who, channel) })),
			...strangers
		]) ?? (group ? badTitle(channel, asked.title) : undefined);
	if (why) throw new Refused(why);
	mustReach(sender, accountId);
	await mustBeOn(db, ownerId, channel);
	const only = people.length === 1 && !strangers.length ? people[0].id : undefined;
	if (!group) {
		const found = only
			? await directChat(db, ownerId, only, channel, sender)
			: strangers[0]?.address &&
				(await directChatWith(db, ownerId, channel, strangers[0].address, sender));
		if (found) return { conversationId: found.id, existing: true };
	}
	if (!sender.startChat || !sender.starts?.(accountId)) {
		throw new Refused(`Yapiba cannot start a chat on ${channel} here. Start it in ${channel}.`);
	}
	if (await busy(db, ownerId, now)) throw new Refused(TOO_MANY);

	const [added] = await db
		.insert(chatStart)
		.values({ ownerId, id, accountId, state: 'creating', createdAt: now, updatedAt: now })
		.onConflictDoNothing()
		.returning();
	// The other copy of this tap got there first, and it does the making.
	if (!added) return earlier((await db.select().from(chatStart).where(mine))[0]);

	const title = group && NEW_CHAT[channel]!.title !== 'none' ? asked.title.trim() : '';
	let chatId: string;
	try {
		({ chatId } = await sender.startChat({
			accountId,
			group,
			...(title && { title }),
			members: [
				...people.map((who) => ({ name: displayName(who), ...addressOf(who, channel) })),
				...strangers.map((who) => ({ name: who.name, ...who.address }))
			]
		}));
	} catch (error) {
		const sure = error instanceof SendError && error.notSent;
		const said = error instanceof SendError ? error.message : 'Something went wrong.';
		const problem = sure ? `${said} No chat was made.` : `${said} ${MAYBE}`;
		await db
			.update(chatStart)
			.set({ state: sure ? 'failed' : 'unknown', problem, updatedAt: now })
			.where(mine);
		return { refused: problem, ...(sure ? { none: true } : { unsure: true }) };
	}
	await db.update(chatStart).set({ state: 'created', chatId, updatedAt: now }).where(mine);
	return finish(chatId, accountId, only);
}

/** Nobody you marked, or archived, is put in a new chat. */
function mustBeWanted(people: Person[]) {
	for (const who of people) {
		if (who.doNotContact) {
			throw new Refused(`${displayName(who)} is marked do not contact.`);
		}
		if (who.archivedAt) throw new Refused(`${displayName(who)} is archived.`);
	}
}

/** The time you picked, and a little either side of it for the real one. */
function times(wanted: Date, now: Date) {
	const ahead = wanted.getTime() - now.getTime();
	if (!(ahead >= SOONEST)) throw new Refused('Pick a time at least 5 minutes from now.');
	if (ahead > YEAR) throw new Refused('Pick a time within a year.');
	return { wantedAt: wanted, sendAt: sendTime(wanted) };
}

/** Holds a message you approved, to go near the time you picked. Beeper is not told yet. */
export async function scheduleMessage(
	db: Db,
	ownerId: string,
	message: {
		id: string;
		conversationId: string;
		text: string;
		at: Date;
		file?: boolean;
		voice?: Voice;
		replyToId?: string;
	},
	now = new Date()
): Promise<Outgoing> {
	const { id, conversationId, text, at, file, voice, replyToId } = message;
	const chat = await chatOf(db, ownerId, conversationId);
	const had = await read(db, ownerId, id);
	if (had) return shape(had);
	await mustBeOn(db, ownerId, chat.channel);
	const replying = await replyOk(db, ownerId, chat, replyToId);
	const attached = voice
		? await describeVoice(db, ownerId, id, chat, { text, voice })
		: file
			? await describe(db, ownerId, id)
			: null;
	await db
		.insert(outbox)
		.values({
			ownerId,
			id,
			conversationId,
			text,
			file: attached,
			replyToId: replying,
			state: 'scheduled',
			...times(at, now),
			theirAt: chat.theirLastAt ?? now,
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoNothing();
	if (chat.needsReplyAt) {
		await db
			.update(conversation)
			.set({ needsReplyAt: null })
			.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, conversationId)));
	}
	return shape(await read(db, ownerId, id));
}

/** Changes a row only while it is still waiting, so it cannot cross with the worker. */
async function change(
	db: Db,
	ownerId: string,
	id: string,
	values: Partial<Row>,
	from: Row['state'][],
	now: Date
) {
	const [row] = await db
		.update(outbox)
		.set({ ...values, updatedAt: now })
		.where(and(one(ownerId, id), inArray(outbox.state, from)))
		.returning();
	if (!row) throw new Refused('It is no longer waiting. Check the chat.');
	return row;
}

const WAITING: Row['state'][] = ['scheduled', 'held'];
/** Why one put back by Undo waits. You were there, so it is not a notification. */
export const PASSED = 'Its time has passed.';

export async function cancel(db: Db, ownerId: string, id: string, now = new Date()) {
	await change(db, ownerId, id, { state: 'cancelled' }, WAITING, now);
	await closeHeldTask(db, ownerId, id);
}

/** Undo of a cancel. One whose time has passed waits for you rather than going at once. */
export async function restore(db: Db, ownerId: string, id: string, now = new Date()) {
	const had = await read(db, ownerId, id);
	if (!had?.sendAt) throw new Refused('Nothing to put back.');
	const passed = had.sendAt <= now;
	const values = passed
		? { state: 'held' as const, problem: PASSED }
		: { state: 'scheduled' as const };
	await change(db, ownerId, id, values, ['cancelled'], now);
}

export async function reschedule(
	db: Db,
	ownerId: string,
	id: string,
	at: Date,
	now = new Date()
): Promise<Outgoing> {
	const had = await read(db, ownerId, id);
	if (!had) throw new Refused('No such message.');
	const chat = await chatOf(db, ownerId, had.conversationId);
	const values = {
		state: 'scheduled' as const,
		...times(at, now),
		theirAt: chat.theirLastAt ?? now,
		handedAt: null,
		problem: null
	};
	const row = await change(db, ownerId, id, values, WAITING, now);
	if (chat.needsReplyAt) {
		await db
			.update(conversation)
			.set({ needsReplyAt: null })
			.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, chat.id)));
	}
	await closeHeldTask(db, ownerId, id);
	return shape(row);
}

/** Your tap on "Send now" for one that was waiting. */
export async function sendWaiting(
	db: Db,
	ownerId: string,
	id: string,
	beeper: MessageSender,
	now = new Date()
): Promise<Outgoing> {
	const had = await read(db, ownerId, id);
	if (!had) throw new Refused('No such message.');
	const chat = await chatOf(db, ownerId, had.conversationId);
	mustReach(beeper, chat.accountId);
	await mustBeOn(db, ownerId, chat.channel);
	if (await busy(db, ownerId, now)) throw new Refused(TOO_MANY);
	const values = { state: 'sending' as const, handedAt: now, problem: null };
	const row = await change(db, ownerId, id, values, WAITING, now);
	await closeHeldTask(db, ownerId, id);
	return (await deliver(db, row, chat.chatId, beeper, now)).sent;
}

const heldTask = (id: string) => `held-${id}`;

async function closeHeldTask(db: Db, ownerId: string, id: string) {
	await closeTasks(db, ownerId, (t) => t.id === heldTask(id));
}

async function closeTasks(
	db: Db,
	ownerId: string,
	which: (t: ReturnType<typeof taskSchema.parse>) => boolean
) {
	const rows = await db.select().from(task).where(eq(task.ownerId, ownerId));
	for (const row of rows) {
		const record = taskSchema.parse(row.data);
		if (record.status === 'done' || !which(record)) continue;
		await db
			.update(task)
			.set({
				data: { ...record, status: 'done', snoozedUntil: undefined, wakeOnReply: undefined },
				version: row.version + 1,
				updatedAt: sql`now()`
			})
			.where(and(eq(task.ownerId, ownerId), eq(task.id, row.id), eq(task.version, row.version)));
	}
}

/** Not sent: it stays in the chat, and shows on the Tasks board, until you decide. */
async function hold(db: Db, row: Row, why: string, now: Date) {
	const [held] = await db
		.update(outbox)
		.set({ state: 'held', problem: why, updatedAt: now })
		.where(and(one(row.ownerId, row.id), eq(outbox.state, 'scheduled')))
		.returning();
	if (!held) return;
	const [chat] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, row.ownerId), eq(conversation.id, row.conversationId)));
	const [who] = chat ? await contactsOf(db, row.ownerId, chat) : [];
	const name = who ? displayName(who) : chat?.title;
	const data = {
		id: heldTask(row.id),
		type: 'own' as const,
		personId: who?.id,
		conversationId: who ? row.conversationId : undefined,
		title: name ? `Scheduled message to ${name} is waiting` : 'A scheduled message is waiting',
		reason: `Not sent. ${why}`,
		assignee: 'me',
		priority: 'High' as const,
		since: now,
		status: 'todo' as const
	};
	await db
		.insert(task)
		.values({ ownerId: row.ownerId, id: data.id, data })
		.onConflictDoUpdate({
			target: [task.ownerId, task.id],
			set: { data, version: sql`${task.version} + 1`, updatedAt: sql`now()` }
		});
}

/** When they last wrote there, asked fresh: the stored history can be minutes behind. */
export type TheirLatest = (chatId: string) => Promise<Date | undefined>;

/**
 * Sends what has come due, or holds it. Called by the timer only. Nothing reaches here that you
 * did not schedule. Says how many Beeper may now have.
 */
export async function runDue(
	db: Db,
	ownerId: string,
	beeper: MessageSender | undefined,
	theirLatest: TheirLatest,
	now = new Date()
) {
	const due = await db
		.select()
		.from(outbox)
		.where(and(eq(outbox.ownerId, ownerId), eq(outbox.state, 'scheduled'), lte(outbox.sendAt, now)))
		.orderBy(asc(outbox.sendAt));
	let handed = 0;
	for (const row of due) {
		if (now.getTime() - row.sendAt!.getTime() > LATE) {
			const why = row.problem ?? 'Yapiba could not send it within 15 minutes of its time.';
			await hold(db, row, why, now);
			continue;
		}
		// Tried a moment ago and certainly did not go: give Beeper a little while.
		if (row.handedAt && now.getTime() - row.handedAt.getTime() < RETRY) continue;
		const [chat] = await db
			.select()
			.from(conversation)
			.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, row.conversationId)));
		if (!chat) {
			await hold(db, row, 'The chat is no longer here.', now);
			continue;
		}
		if (!(await channelOn(db, ownerId, chat.channel))) {
			await hold(db, row, `${chat.channel} is paused. Turn it on in Settings, then send it.`, now);
			continue;
		}
		const contacts = await contactsOf(db, ownerId, chat);
		if (contacts.some((c) => c.doNotContact)) {
			await hold(db, row, 'They are marked do not contact.', now);
			continue;
		}
		if (contacts.some((c) => c.archivedAt)) {
			await hold(db, row, 'They are archived.', now);
			continue;
		}
		if (!beeper) continue;
		if (!canReach(beeper, chat.accountId)) {
			await hold(db, row, ELSEWHERE, now);
			continue;
		}
		const since = row.theirAt ?? row.createdAt;
		let latest = chat.theirLastAt ?? undefined;
		try {
			const fresh = await theirLatest(chat.chatId);
			if (fresh && (!latest || fresh > latest)) latest = fresh;
		} catch {
			// Cannot tell whether they wrote, so not yet.
			await set(db, ownerId, row.id, { problem: 'Messages could not be reached.' }, now);
			continue;
		}
		if (latest && latest > since) {
			await hold(db, row, 'They wrote after you scheduled it.', now);
			continue;
		}
		if (await busy(db, ownerId, now)) continue;
		// Only if it is still the same waiting message: you may have just changed it.
		const [claimed] = await db
			.update(outbox)
			.set({ state: 'sending', handedAt: now, updatedAt: now })
			.where(
				and(one(ownerId, row.id), eq(outbox.state, 'scheduled'), eq(outbox.sendAt, row.sendAt!))
			)
			.returning();
		if (!claimed) continue;
		const { sent, certainlyNot } = await deliver(db, claimed, chat.chatId, beeper, now);
		if (certainlyNot) {
			await set(db, ownerId, row.id, { state: 'scheduled', problem: sent.problem }, now);
		} else handed++;
	}
	return handed;
}

/** A scheduled message went: close what was owed to them when you scheduled it. */
async function settleOwed(db: Db, row: Row) {
	const [chat] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, row.ownerId), eq(conversation.id, row.conversationId)));
	const [who] = chat ? await contactsOf(db, row.ownerId, chat) : [];
	if (!who) return;
	await closeTasks(
		db,
		row.ownerId,
		(t) => t.since <= row.createdAt && closedBySending([t], who.id).length > 0
	);
}

/** Asks Beeper about anything still on its way. Only reads. */
export async function refresh(db: Db, ownerId: string, beeper: MessageSender, now = new Date()) {
	const open = await db
		.select()
		.from(outbox)
		.where(and(eq(outbox.ownerId, ownerId), eq(outbox.state, 'sending')));
	for (const row of open) {
		const stale = now.getTime() - (row.handedAt ?? row.createdAt).getTime() > GIVE_UP;
		let found: Awaited<ReturnType<MessageSender['check']>> | undefined;
		if (row.chatId && row.pendingId) {
			found = await beeper.check(row.chatId, row.pendingId).catch(() => undefined);
		}
		if (found?.state === 'sent') {
			await set(db, ownerId, row.id, { state: 'sent', messageId: found.messageId ?? null }, now);
			if (row.wantedAt) await settleOwed(db, row);
		} else if (found?.state === 'failed') {
			const problem = 'The network did not accept it.';
			await set(db, ownerId, row.id, { state: 'failed', problem }, now);
		} else if (stale) {
			const problem = 'It was never confirmed whether it went.';
			await set(db, ownerId, row.id, { state: 'unknown', problem }, now);
		}
	}
}

/** What to show in these chats: the last day's, and anything not settled until you clear it. */
export async function outgoing(
	db: Db,
	ownerId: string,
	conversationIds: string[],
	now = new Date()
): Promise<Outgoing[]> {
	if (!conversationIds.length) return [];
	const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();
	const rows = await db
		.select()
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				inArray(outbox.conversationId, conversationIds),
				eq(outbox.cleared, false),
				or(
					inArray(outbox.state, ['scheduled', 'held', 'sending', 'failed', 'unknown']),
					and(
						eq(outbox.state, 'sent'),
						sql`coalesce(${outbox.handedAt}, ${outbox.createdAt}) > ${dayAgo}::timestamptz`
					)
				)
			)
		)
		// Anything gone first, then what is still to go, soonest first.
		.orderBy(
			sql`${outbox.state} in ('scheduled', 'held')`,
			sql`case when ${outbox.state} in ('scheduled', 'held') then ${outbox.sendAt}
				else coalesce(${outbox.handedAt}, ${outbox.createdAt}) end`
		);
	return rows.map(shape);
}

/** For the Messages list: scheduled messages that need you. */
export async function heldNotice(db: Db, ownerId: string): Promise<InboxPage['held']> {
	const rows = await db
		.select()
		.from(outbox)
		.where(and(eq(outbox.ownerId, ownerId), eq(outbox.state, 'held')))
		.orderBy(asc(outbox.sendAt));
	if (!rows.length) return undefined;
	const [chat] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, rows[0].conversationId)));
	if (!chat) return undefined;
	const [who] = await contactsOf(db, ownerId, chat);
	return { count: rows.length, conversationId: chat.id, kind: chat.kind, personId: who?.id };
}

/** Takes a failed or unknown one off the screen. The record stays. */
export async function clearOutgoing(db: Db, ownerId: string, id: string) {
	await db
		.update(outbox)
		.set({ cleared: true, updatedAt: sql`now()` })
		.where(and(one(ownerId, id), inArray(outbox.state, ['failed', 'unknown'])));
}

/**
 * Puts a reaction on a message, or takes it off. It is not queued or retried by itself, and Beeper
 * treats a repeat as the same reaction, so a second call is safe.
 */
export async function reactTo(
	db: Db,
	ownerId: string,
	{
		conversationId,
		messageId,
		key,
		on
	}: { conversationId: string; messageId: string; key: string; on: boolean },
	beeper: MessageSender,
	now = new Date()
) {
	const chat = await chatOf(db, ownerId, conversationId);
	if (!supportsReactions(chat.channel)) {
		throw new Refused(`${chat.channel} cannot take a reaction.`);
	}
	mustReach(beeper, chat.accountId);
	await mustBeOn(db, ownerId, chat.channel);
	const [found] = await db
		.select()
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				eq(message.id, messageId)
			)
		);
	if (!found || found.reaction || found.deleted) throw new Refused('You cannot react to that.');
	if (await busy(db, ownerId, now)) throw new Refused(TOO_MANY);
	try {
		await beeper.react(chat.chatId, messageId, key, on);
	} catch (error) {
		throw new Refused(error instanceof SendError ? error.message : 'Something went wrong.');
	}
	// Shown at once; Beeper's own copy replaces this the next time the message is read.
	const mine = on
		? [...new Set([...found.myReactions, key])]
		: found.myReactions.filter((k) => k !== key);
	// Others may have used the same reaction, so only one copy of it is added or taken out.
	const all = on
		? found.reactions.includes(key)
			? found.reactions
			: [...found.reactions, key]
		: removeOne(found.reactions, key);
	await db
		.update(message)
		.set({ myReactions: mine, reactions: all, updatedAt: now })
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				eq(message.id, messageId)
			)
		);
	return { myReactions: mine };
}

/** Longer than an Undo is offered for. */
export const UNDO_WINDOW = 30_000;

export type ReadTarget = { id: string; at: Date };

/**
 * Tells the message source that chats were read, or marked unread, where the owner asks for that
 * ("Sync read status") and has sending on. `at` is the newest message the screen had, so one
 * that arrived since is not reported as read. Best effort: what fails is not tried again.
 */
export async function syncRead(
	db: Db,
	ownerId: string,
	action: 'read' | 'unread',
	targets: ReadTarget[],
	sender?: MessageSender
) {
	if (!general().syncReadStatus) return;
	const source = sender ?? (await senderFor(db, ownerId));
	if (!source) return;
	for (const { id, at } of targets) {
		try {
			const chat = await chatOf(db, ownerId, id);
			if (!canReach(source, chat.accountId)) continue;
			if (!(await channelOn(db, ownerId, chat.channel))) continue;
			if (action === 'unread') {
				await source.markUnread?.(chat.chatId);
				continue;
			}
			const [newest] = await db
				.select({ id: message.id })
				.from(message)
				.where(
					and(eq(message.ownerId, ownerId), eq(message.conversationId, id), lte(message.at, at))
				)
				.orderBy(desc(message.at), desc(message.id))
				.limit(1);
			if (newest) await source.markRead?.(chat.chatId, newest.id);
		} catch {
			// The chat is still marked here. Nothing about it is logged.
		}
	}
}

/**
 * The same for a mark that offers Undo: it waits, then tells the source only what still stands.
 * A restart in that time drops it.
 */
export function syncMarkLater(
	db: Db,
	ownerId: string,
	action: 'read' | 'unread',
	targets: ReadTarget[],
	sender?: MessageSender,
	wait = UNDO_WINDOW
) {
	if (!general().syncReadStatus) return;
	setTimeout(async () => {
		try {
			const standing: ReadTarget[] = [];
			for (const target of targets) {
				const [row] = await db
					.select({ seenAt: conversation.seenAt, markedUnread: conversation.markedUnread })
					.from(conversation)
					.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, target.id)));
				if (!row) continue;
				const stands =
					action === 'unread'
						? row.markedUnread
						: !row.markedUnread && !!row.seenAt && row.seenAt >= target.at;
				if (stands) standing.push(target);
			}
			await syncRead(db, ownerId, action, standing, sender);
		} catch {
			// As above.
		}
	}, wait).unref();
}

/** Takes one copy of a reaction out of the list: others may have used the same one. */
function removeOne(list: string[], key: string) {
	const at = list.indexOf(key);
	return at < 0 ? list : [...list.slice(0, at), ...list.slice(at + 1)];
}

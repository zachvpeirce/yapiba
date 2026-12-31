/**
 * Copies messages from a backend (`../backend/`) into the database. Safe to run again at any time: a
 * message already stored is updated, never added. A place reached is only saved once everything up
 * to it is stored, so a run that stops halfway is finished by the next one.
 * See docs/MESSAGES.md.
 */
import { wakeForReply } from '../wake.ts';
import { createHash } from 'node:crypto';
import { and, eq, gte, lte, notInArray, sql } from 'drizzle-orm';
import { e164, handleOf, type Seen } from '../../handles.ts';
import { receiptOf } from '../../receipts.ts';
import { isReaction } from '../../rules.ts';
import type { Channel, StoredAttachment } from '../../types.ts';
import { emitAutomationEvent } from '../automations/events.ts';
import { pausedChannels } from '../channels.ts';
import type { Db } from '../db/index.ts';
import { channelIdentity, conversation, ingestState, message, participant } from '../db/schema.ts';
import { expireDraftsForConversation } from '../drafts.ts';
import { summarise } from '../messages.ts';
import { notifyNewMessages } from '../push.ts';
import {
	BackendError,
	type BackendChat,
	type BackendMessage,
	type MessageReader
} from '../backend/index.ts';
import { beeper } from '../backend/beeper.ts';
import { linkHandles } from './link.ts';

const DAY = 86_400_000;
/** A first run takes a long while, so contacts are matched along the way too. */
const LINK_EVERY = 100;
/** How far back the first backfill goes. Nothing stored is ever removed for being old. */
const FIRST_BACKFILL = 365 * DAY;
/** Chats this lively are read again, to notice edits and deletions. */
const RECENT = 7 * DAY;
/** How close in time a temporary copy of a sent message is to its real one. */
const PENDING_WINDOW = 2 * 60_000;

export const hashId = (prefix: string, ...parts: string[]) =>
	`${prefix}-${createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 24)}`;

export const conversationId = (accountId: string, chatId: string) => hashId('b', accountId, chatId);

type State = typeof ingestState.$inferSelect;

export type Report = { chats: number; read: number; messages: number; failed: number };

/** What a full run learns about the accounts, kept for reading single chats later. */
export type Known = {
	channels?: Map<string, Channel>;
	/** Numbers from each contact list, by the network's id. */
	books?: Map<string, Map<string, string>>;
};

export type Options = {
	now?: () => Date;
	/** History pages the slow pass may read in one run. */
	backfillPages?: number;
	/** Wait between history pages of the slow pass. */
	pause?: number;
	/** Called once Beeper has answered, long before a big run ends. */
	answered?: () => Promise<unknown>;
	/** Filled in by the run. */
	known?: Known;
	/** Called between chats, so something urgent need not wait for a long run to end. */
	between?: () => Promise<unknown>;
};

/** By the source's own type, or by the words some networks send in its place. */
export const reacts = (m: BackendMessage) => isReaction({ text: m.text, reaction: m.reaction });

/** Postgres refuses a zero byte in a name or a title. */
const clean = (text = '') => text.replaceAll('\0', '');

async function saveState(
	db: Db,
	ownerId: string,
	id: string,
	values: Partial<Omit<State, 'ownerId' | 'conversationId'>>
) {
	await db
		.insert(ingestState)
		.values({ ...values, ownerId, conversationId: id })
		.onConflictDoUpdate({
			target: [ingestState.ownerId, ingestState.conversationId],
			set: { ...values, updatedAt: sql`now()` }
		});
}

const sameAs = (ownerId: string, channel: Channel, normalised: string) =>
	and(
		eq(channelIdentity.ownerId, ownerId),
		eq(channelIdentity.channel, channel),
		eq(channelIdentity.normalised, normalised)
	);

/** `own` is their one-to-one chat, whose name for them wins over a group's shorter one. */
async function saveIdentity(db: Db, ownerId: string, channel: Channel, seen: Seen, own: boolean) {
	const found = handleOf(channel, { ...seen, fullName: clean(seen.fullName) });
	// One that has since gained a number keeps its first id.
	const [kept] = await db
		.select({ id: channelIdentity.id })
		.from(channelIdentity)
		.where(sameAs(ownerId, channel, found.normalised));
	const id = kept?.id ?? hashId('i', channel, found.normalised);
	await db
		.insert(channelIdentity)
		.values({ ownerId, id, channel, ...found })
		.onConflictDoUpdate({
			target: [channelIdentity.ownerId, channelIdentity.id],
			set: {
				// No name never replaces a name.
				name: own
					? sql`coalesce(nullif(excluded.name, ''), ${channelIdentity.name})`
					: sql`coalesce(nullif(${channelIdentity.name}, ''), excluded.name)`,
				updatedAt: sql`now()`
			}
		});
	return id;
}

/** Far more contacts than anyone has, so a list that never ends is stopped. */
const CONTACT_PAGES = 100;

/**
 * Phone numbers from an account's contact list, by the network's id for each person. WhatsApp
 * ids are not numbers, so this is how most of them get one. Without the list, messages are
 * still read and the next run asks again.
 */
async function numbersOf(api: MessageReader, accountId: string) {
	const numbers = new Map<string, string>();
	const used = new Set<string>();
	let cursor: string | undefined;
	try {
		for (let pages = 0; api.contacts && pages < CONTACT_PAGES; pages++) {
			const page = await api.contacts(accountId, cursor);
			for (const person of page.people) {
				const number = e164(person.phoneNumber ?? '');
				if (number && !person.isSelf) numbers.set(person.id, number);
			}
			cursor = page.next;
			if (!cursor || used.has(cursor)) break;
			used.add(cursor);
		}
	} catch (error) {
		if (!(error instanceof BackendError)) throw error;
	}
	return numbers;
}

/**
 * Senders stored before their number was known get it now. Where the number is already
 * another sender, the two become one. A link you made or refused is kept either way.
 */
async function adoptNumbers(
	db: Db,
	ownerId: string,
	channel: Channel,
	numbers: Map<string, string>
) {
	const rows = await db
		.select()
		.from(channelIdentity)
		.where(
			and(
				eq(channelIdentity.ownerId, ownerId),
				eq(channelIdentity.channel, channel),
				sql`${channelIdentity.normalised} like 'id:%'`
			)
		);
	const byId = (id: string) =>
		and(eq(channelIdentity.ownerId, ownerId), eq(channelIdentity.id, id));
	for (const row of rows) {
		const number = numbers.get(row.normalised.slice('id:'.length));
		if (!number) continue;
		await db.transaction(async (tx) => {
			const [other] = await tx
				.select()
				.from(channelIdentity)
				.where(sameAs(ownerId, channel, number));
			if (!other) {
				await tx
					.update(channelIdentity)
					.set({ handle: number, normalised: number, onContact: false, updatedAt: sql`now()` })
					.where(byId(row.id));
				return;
			}
			const mine = and(eq(participant.ownerId, ownerId), eq(participant.identityId, row.id));
			for (const { conversationId } of await tx.select().from(participant).where(mine)) {
				await tx
					.insert(participant)
					.values({ ownerId, conversationId, identityId: other.id })
					.onConflictDoNothing();
			}
			await tx.delete(participant).where(mine);
			await tx
				.update(message)
				.set({ senderId: other.id })
				.where(and(eq(message.ownerId, ownerId), eq(message.senderId, row.id)));
			await tx
				.update(conversation)
				.set({ lastSenderId: other.id })
				.where(and(eq(conversation.ownerId, ownerId), eq(conversation.lastSenderId, row.id)));
			const carry =
				row.confirmed && row.contactId && !other.confirmed
					? { contactId: row.contactId, confirmed: true, onContact: false, candidates: [] }
					: {};
			await tx
				.update(channelIdentity)
				.set({ ...carry, rejected: [...new Set([...other.rejected, ...row.rejected])] })
				.where(byId(other.id));
			await tx.delete(channelIdentity).where(byId(row.id));
		});
	}
}

type Chat = {
	id: string;
	channel: Channel;
	direct: boolean;
	/** Numbers from the contact list, by the network's id. */
	numbers: Map<string, string>;
	seen: Map<string, Seen>;
	known: Map<string, string>;
	/** Your own id in this chat, to tell your reactions from theirs. */
	self?: string;
	/** Whether a message you send shows under another id first, as Beeper's do. */
	temporaryIds: boolean;
};

/** The identity id for a sender, adding one for someone the chat list did not name. */
async function senderOf(db: Db, ownerId: string, chat: Chat, m: BackendMessage) {
	if (m.fromMe || !m.senderId) return null;
	let id = chat.known.get(m.senderId);
	if (!id) {
		const seen = chat.seen.get(m.senderId) ?? {
			id: m.senderId,
			fullName: m.senderName,
			phoneNumber: chat.numbers.get(m.senderId)
		};
		id = await saveIdentity(db, ownerId, chat.channel, seen, chat.direct);
		chat.known.set(m.senderId, id);
	}
	return id;
}

/** `given` collects what one walk through a chat has been given, over all its pages. */
async function store(
	db: Db,
	ownerId: string,
	chat: Chat,
	items: BackendMessage[],
	given = new Set<string>()
) {
	const rows = new Map<string, typeof message.$inferInsert>();
	for (const m of items) {
		if (m.hidden || !m.id || Number.isNaN(m.at.getTime())) continue;
		rows.set(m.id, {
			ownerId,
			conversationId: chat.id,
			id: m.id,
			senderId: await senderOf(db, ownerId, chat, m),
			fromMe: m.fromMe,
			at: m.at,
			text: m.text,
			reaction: reacts(m),
			reactions: m.reactions.map((r) => r.key),
			myReactions: m.reactions.flatMap((r) =>
				chat.self && r.senderId === chat.self ? [r.key] : []
			),
			replyToId: m.replyToId ?? null,
			edited: m.edited,
			deleted: m.deleted,
			receipt: receiptOf(
				{ isSender: m.fromMe, seen: m.seen, sendStatus: m.sendStatus },
				new Set(chat.seen.keys())
			),
			attachments: m.attachments
		});
	}
	if (!rows.size) return 0;
	await db
		.insert(message)
		.values([...rows.values()])
		.onConflictDoUpdate({
			target: [message.ownerId, message.conversationId, message.id],
			set: {
				senderId: sql`excluded.sender_id`,
				fromMe: sql`excluded.from_me`,
				// A deleted or emptied message never replaces the text already kept.
				text: sql`case
					when (excluded.deleted or ${message.deleted}) and ${message.text} <> '' then ${message.text}
					else coalesce(nullif(excluded.text, ''), ${message.text}) end`,
				// Where the words already kept stay, so does what they were taken for.
				reaction: sql`excluded.reaction
					or ((excluded.deleted or excluded.text = '') and ${message.reaction})`,
				reactions: sql`excluded.reactions`,
				myReactions: sql`excluded.my_reactions`,
				replyToId: sql`coalesce(excluded.reply_to_id, ${message.replyToId})`,
				edited: sql`${message.edited} or excluded.edited`,
				deleted: sql`${message.deleted} or excluded.deleted`,
				// Only ever forward: read, then delivered, then sent.
				receipt: sql`case
					when ${message.receipt} = 'read' or excluded.receipt = 'read' then 'read'
					when ${message.receipt} = 'delivered' or excluded.receipt = 'delivered' then 'delivered'
					else coalesce(excluded.receipt, ${message.receipt}) end`,
				attachments: sql`case when excluded.attachments = '[]'::jsonb
					then ${message.attachments} else excluded.attachments end`,
				updatedAt: sql`now()`
			}
		});
	for (const id of rows.keys()) given.add(id);
	if (chat.temporaryIds) await dropPending(db, ownerId, chat.id, [...rows.values()], given);
	return rows.size;
}

/**
 * A message you send first shows under a temporary id, then under its real one. Once the real
 * one is stored the temporary copy (same words, same moment, not in what Beeper just gave)
 * goes, so it is never shown twice. Only your own messages are ever touched.
 */
async function dropPending(
	db: Db,
	ownerId: string,
	chatId: string,
	rows: (typeof message.$inferInsert)[],
	given: Set<string>
) {
	const ids = [...given];
	for (const r of rows) {
		if (!r.fromMe || r.reaction || !r.text) continue;
		const from = new Date(r.at.getTime() - PENDING_WINDOW);
		const to = new Date(r.at.getTime() + PENDING_WINDOW);
		await db
			.delete(message)
			.where(
				and(
					eq(message.ownerId, ownerId),
					eq(message.conversationId, chatId),
					eq(message.fromMe, true),
					eq(message.text, r.text!),
					gte(message.at, from),
					lte(message.at, to),
					notInArray(message.id, ids)
				)
			);
	}
}

/** The first look at a chat: only its newest page. The rest is left to the slow pass. */
async function first(
	db: Db,
	ownerId: string,
	api: MessageReader,
	chat: Chat,
	at: Date,
	raw: string
) {
	const cutoff = new Date(at.getTime() - FIRST_BACKFILL);
	const page = await api.messages(raw);
	const items = page.messages;
	const inRange = items.filter((m) => m.at >= cutoff);
	const newest = items.length ? new Date(Math.max(...items.map((m) => m.at.getTime()))) : null;
	let count = 0;
	let backfill: State['backfill'] = 'done';

	if (inRange.length) {
		count = await store(db, ownerId, chat, inRange);
		if (inRange.length === items.length) backfill = page.more ? 'more' : 'start';
	} else {
		// Quiet for over a year: keep only when you last spoke.
		const spoken = items.filter((m) => !reacts(m) && !m.hidden);
		const last = spoken.length ? Math.max(...spoken.map((m) => m.at.getTime())) : null;
		if (last) {
			await db
				.update(conversation)
				.set({ lastMessageAt: new Date(last) })
				.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, chat.id)));
		} else backfill = 'start';
	}
	await saveState(db, ownerId, chat.id, {
		newestAt: newest,
		backfillTo: cutoff,
		oldestCursor: page.older ?? null,
		backfill,
		backfillCheckedAt: at,
		lastSuccessAt: at,
		lastError: null
	});
	return count;
}

/** Everything newer than the place reached, walking back from the newest. */
async function newer(
	db: Db,
	ownerId: string,
	api: MessageReader,
	chat: Chat,
	state: State,
	at: Date,
	raw: string
) {
	const reached = state.newestAt?.getTime() ?? 0;
	const floor = state.backfillTo ?? new Date(at.getTime() - FIRST_BACKFILL);
	let newest = reached;
	let count = 0;
	let cursor: string | undefined;
	const used = new Set<string>();
	const given = new Set<string>();
	const freshIncoming: BackendMessage[] = [];
	let newestLiveAt: Date | undefined;
	for (;;) {
		const page = await api.messages(raw, cursor);
		const items = page.messages;
		count += await store(
			db,
			ownerId,
			chat,
			items.filter((m) => m.at >= floor),
			given
		);
		for (const m of items) {
			const ts = m.at.getTime() || 0;
			newest = Math.max(newest, ts);
			if (reached > 0 && ts > reached && !m.hidden && !reacts(m)) {
				if (!newestLiveAt || ts > newestLiveAt.getTime()) newestLiveAt = new Date(ts);
				if (!m.fromMe) freshIncoming.push(m);
			}
		}
		const oldest = Math.min(...items.map((m) => m.at.getTime()));
		if (!page.more || !items.length || oldest <= Math.max(reached, floor.getTime())) break;
		cursor = page.older;
		if (!cursor || used.has(cursor)) break;
		used.add(cursor);
	}
	await saveState(db, ownerId, chat.id, {
		newestAt: newest ? new Date(newest) : null,
		lastSuccessAt: at,
		lastError: null
	});
	// Only live incremental messages (never initial or historical backfill) invalidate drafts and fire automations.
	if (newestLiveAt) {
		await expireDraftsForConversation(db, ownerId, chat.id, newestLiveAt);
	}
	if (freshIncoming.length) {
		const newest = Math.max(...freshIncoming.map((m) => m.at.getTime()));
		await wakeForReply(db, ownerId, chat.id, new Date(newest));
	}
	for (const m of freshIncoming) {
		emitAutomationEvent(db, {
			kind: 'message.received',
			ownerId,
			conversationId: chat.id,
			message: {
				id: m.id,
				at: m.at,
				fromMe: false,
				reaction: false,
				channel: chat.channel,
				hasAttachments: !!m.attachments?.length
			}
		});
	}
	return count;
}

/** One older page for one chat. Saved as it goes, so it can stop anywhere. */
async function older(
	db: Db,
	ownerId: string,
	api: MessageReader,
	chat: Chat,
	state: State,
	at: Date,
	raw: string
) {
	const floor = state.backfillTo!;
	const cursor = state.oldestCursor ?? undefined;
	const page = await api.messages(raw, cursor);
	const items = page.messages;
	const count = await store(
		db,
		ownerId,
		{ ...chat, temporaryIds: false },
		items.filter((m) => m.at >= floor)
	);
	const next = page.older;
	const past = items.some((m) => m.at < floor);
	// "No more" may only mean Beeper has not fetched them yet, so it is asked again later.
	const stuck = !page.more || !items.length || !next || next === cursor;
	Object.assign(state, {
		oldestCursor: next ?? state.oldestCursor,
		backfill: past ? 'done' : stuck ? 'start' : 'more'
	});
	await saveState(db, ownerId, chat.id, {
		oldestCursor: state.oldestCursor,
		backfill: state.backfill,
		backfillCheckedAt: at,
		lastError: null
	});
	return count;
}

async function allChats(api: MessageReader) {
	const chats = new Map<string, BackendChat>();
	const used = new Set<string>();
	let cursor: string | undefined;
	do {
		const page = await api.chats(cursor);
		for (const chat of page.chats) chats.set(chat.id, chat);
		cursor = page.next;
		if (cursor && used.has(cursor)) throw new BackendError('The chat list repeated a page.', true);
		if (cursor) used.add(cursor);
	} while (cursor);
	return [...chats.values()];
}

/**
 * One run: copy what is new, then match handles to contacts. Matching also happens when Beeper
 * stops halfway or is closed, so it never waits for a run that goes all the way through.
 */
export async function ingest(db: Db, ownerId: string, api: MessageReader, options: Options = {}) {
	let report: Report;
	try {
		report = await copy(db, ownerId, api, options);
	} catch (error) {
		// The reason for stopping matters more than anything matching runs into.
		await linkHandles(db, ownerId).catch(() => {});
		throw error;
	}
	await linkHandles(db, ownerId);
	return report;
}

/** One chat that fails is noted and the rest carry on. */
async function attempt(
	db: Db,
	ownerId: string,
	report: Report,
	id: string,
	work: () => Promise<number>
) {
	try {
		report.messages += await work();
		report.read++;
		await summarise(db, ownerId, id);
		// After the summary, which it reads, and here so a new sender's first message counts too.
		notifyNewMessages(db, ownerId, id);
		return true;
	} catch (error) {
		if (error instanceof BackendError && error.fatal) throw error;
		report.failed++;
		const reason = error instanceof BackendError ? error.message : 'Could not store this chat.';
		await saveState(db, ownerId, id, { lastError: reason });
		return false;
	}
}

/** A chat as Beeper describes it, made ready for storing its messages. */
function prepare(found: BackendChat, channel: Channel, numbers: Map<string, string>) {
	const others = found.participants
		.filter((p) => !p.isSelf)
		.map((p) => ({ ...p, phoneNumber: p.phoneNumber || numbers.get(p.id) }));
	const chat: Chat = {
		id: conversationId(found.accountId, found.id),
		channel,
		direct: found.type !== 'group',
		numbers,
		seen: new Map(others.map((p) => [p.id, p])),
		known: new Map(),
		temporaryIds: beeper.owns(found.accountId),
		self: found.participants.find((p) => p.isSelf)?.id
	};
	const members = others.map((p) => [p.id, p.fullName]);
	const fingerprint = JSON.stringify([
		found.title,
		found.type,
		found.lastActivity,
		found.unreadCount,
		members,
		// Only where there is one, so other chats are not all read again. Last, for `sameMembers`.
		...(found.voiceSeconds ? [found.voiceSeconds] : [])
	]);
	return { chat, others, members, fingerprint };
}

/** Saves the chat and who is in it, then whatever is new in it. */
async function readChat(
	db: Db,
	ownerId: string,
	api: MessageReader,
	found: BackendChat,
	{ chat, others, fingerprint }: ReturnType<typeof prepare>,
	state: State | undefined,
	at: Date,
	report: Report
) {
	const { id, channel } = chat;
	const row = {
		accountId: found.accountId,
		chatId: found.id,
		channel,
		kind: found.type === 'group' ? ('group' as const) : ('direct' as const),
		title: clean(found.title || others[0]?.fullName),
		lastActivity: Date.parse(found.lastActivity ?? '') ? new Date(found.lastActivity!) : null,
		unreadCount: found.unreadCount ?? 0,
		voiceSeconds: found.voiceSeconds ?? null
	};
	await db
		.insert(conversation)
		.values({ ownerId, id, ...row })
		.onConflictDoUpdate({
			target: [conversation.ownerId, conversation.id],
			set: { ...row, updatedAt: sql`now()` }
		});
	for (const person of others) {
		const identityId = await saveIdentity(db, ownerId, channel, person, chat.direct);
		chat.known.set(person.id, identityId);
		await db
			.insert(participant)
			.values({ ownerId, conversationId: id, identityId })
			.onConflictDoNothing();
	}

	const stored = await attempt(db, ownerId, report, id, () =>
		state?.lastSuccessAt
			? newer(db, ownerId, api, chat, state, at, found.id)
			: first(db, ownerId, api, chat, at, found.id)
	);
	if (stored) await saveState(db, ownerId, id, { fingerprint });
}

/** Whether the people named last time are the ones named now. */
function sameMembers(before: string | null | undefined, now: unknown) {
	return !!before && JSON.stringify(JSON.parse(before)[4]) === JSON.stringify(now);
}

/**
 * Reads just these chats, for when Beeper says they changed. Uses what the last full run
 * learnt, so it does nothing until there has been one. Older history, other chats and the
 * contact list are left to the full run.
 */
export async function ingestChats(
	db: Db,
	ownerId: string,
	api: MessageReader,
	chatIds: string[],
	known: Known,
	{ now = () => new Date() }: Pick<Options, 'now'> = {}
): Promise<Report> {
	const report: Report = { chats: 0, read: 0, messages: 0, failed: 0 };
	const { channels, books } = known;
	if (!channels || !books) return report;
	const paused = await pausedChannels(db, ownerId);
	const at = now();
	let strangers = false;
	for (const chatId of chatIds) {
		let found: BackendChat;
		try {
			found = await api.chat(chatId);
		} catch (error) {
			if (error instanceof BackendError && !error.fatal) {
				report.failed++;
				continue;
			}
			throw error;
		}
		const channel = channels.get(found.accountId);
		if (!channel || paused.has(channel)) continue;
		report.chats++;
		const ready = prepare(found, channel, books.get(found.accountId) ?? new Map());
		const [state] = await db
			.select()
			.from(ingestState)
			.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.conversationId, ready.chat.id)));
		strangers ||= !sameMembers(state?.fingerprint, ready.members);
		await readChat(db, ownerId, api, found, ready, state, at, report);
	}
	// Matching looks at everyone, so only when there may be someone new to match.
	if (strangers) await linkHandles(db, ownerId);
	return report;
}

async function copy(
	db: Db,
	ownerId: string,
	api: MessageReader,
	{ now = () => new Date(), backfillPages = 300, pause = 100, answered, known, between }: Options
): Promise<Report> {
	const report: Report = { chats: 0, read: 0, messages: 0, failed: 0 };
	const at = now();
	// A channel that is switched off is not read at all. The source keeps its own copy.
	const paused = await pausedChannels(db, ownerId);

	const channels = new Map<string, Channel>();
	for (const a of await api.accounts()) channels.set(a.accountId, a.channel);
	if (!channels.size) {
		const source = api.id === 'beeper' ? 'Beeper' : 'Matrix';
		throw new BackendError(`${source} has no account that Yapiba reads.`, true);
	}
	await answered?.();

	// Only WhatsApp: elsewhere either the id holds the number or there is none to match on.
	const books = new Map<string, Map<string, string>>();
	for (const [accountId, channel] of channels) {
		if (channel !== 'WhatsApp' || paused.has(channel)) continue;
		const numbers = await numbersOf(api, accountId);
		await adoptNumbers(db, ownerId, channel, numbers);
		books.set(accountId, numbers);
	}
	if (known) Object.assign(known, { channels, books });

	const states = new Map(
		(await db.select().from(ingestState).where(eq(ingestState.ownerId, ownerId))).map((s) => [
			s.conversationId,
			s
		])
	);
	const chats = new Map<string, { chat: Chat; raw: string }>();

	for (const found of await allChats(api)) {
		const channel = channels.get(found.accountId);
		if (!channel || paused.has(channel)) continue;
		report.chats++;
		const ready = prepare(found, channel, books.get(found.accountId) ?? new Map());
		const { id } = ready.chat;
		chats.set(id, { chat: ready.chat, raw: found.id });

		const state = states.get(id);
		const changed = state?.fingerprint !== ready.fingerprint;
		const lively = Date.parse(found.lastActivity ?? '') > at.getTime() - RECENT;
		if (!changed && !lively && state?.lastSuccessAt && !state.lastError) continue;

		await between?.();
		await readChat(db, ownerId, api, found, ready, state, at, report);
		if (report.read && report.read % LINK_EVERY === 0) await linkHandles(db, ownerId);
	}
	await linkHandles(db, ownerId);

	// The slow pass: older messages, newest chats first, within a budget.
	const waiting = await db
		.select({ state: ingestState })
		.from(ingestState)
		.innerJoin(
			conversation,
			and(
				eq(conversation.ownerId, ingestState.ownerId),
				eq(conversation.id, ingestState.conversationId)
			)
		)
		.where(
			and(
				eq(ingestState.ownerId, ownerId),
				sql`(${ingestState.backfill} = 'more' or (${ingestState.backfill} = 'start'
					and ${ingestState.backfillCheckedAt} <= ${new Date(at.getTime() - DAY).toISOString()}))`
			)
		)
		.orderBy(sql`${conversation.lastMessageAt} desc nulls last`);
	let pages = 0;
	for (const { state } of waiting) {
		const found = chats.get(state.conversationId);
		if (!found || pages >= backfillPages) continue;
		do {
			pages++;
			await between?.();
			const ok = await attempt(db, ownerId, report, state.conversationId, () =>
				older(db, ownerId, api, found.chat, state, at, found.raw)
			);
			if (!ok) break;
			if (pause) await new Promise((done) => setTimeout(done, pause));
		} while (state.backfill === 'more' && pages < backfillPages);
	}

	return report;
}

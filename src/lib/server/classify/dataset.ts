/** Past bursts, each with what a classifier would have been told then and what you did next. */
import { createHash } from 'node:crypto';
import { and, count, desc, eq } from 'drizzle-orm';
import { isReaction } from '../../rules.ts';
import type { Channel, Person } from '../../types.ts';
import type { Db } from '../db/index.ts';
import { channelIdentity, conversation, ingestState, message, participant } from '../db/schema.ts';
import { load } from '../records.ts';
import { looksAutomated, shortCode } from './automated.ts';
import {
	answers,
	bursts,
	modelState,
	type Burst,
	type Chat,
	type ChatMessage,
	type ModelState
} from './state.ts';

/** One line of the data set. No ids from Beeper, no handles, no numbers. */
export type Example = {
	/** Made up from the chat and time, and the same after a rebuild. */
	id: string;
	/** Made up, one per contact or unsaved sender, so no conversation can crowd out the rest. */
	person: string;
	at: string;
	channel: Channel;
	/** A saved contact. */
	saved: boolean;
	/** "Never needs a reply" is set today, on the contact or the chat. */
	muted: boolean;
	/** From their message to your answer. Null when you never answered. */
	delaySeconds: number | null;
	/** You marked it as needing a reply. */
	flagged: boolean;
	/** You (probably) reacted to it. A reaction is not a reply. */
	iReacted: boolean;
	/** Share of this person's earlier bursts you had answered by then. */
	personRate: number | null;
	/** How many earlier bursts that share is of. */
	personBursts: number;
	/** What the app's own rules say: a reply is owed (not a sign-off, not automated, not muted). */
	appSaysReply: boolean;
	state: ModelState;
};

export type Source = Chat & {
	id: string;
	/** What the network shows for them. Only used to spot automated senders; never stored. */
	sender: string;
	needsReplyAt: Date | null;
	noReplies: boolean;
	messages: (ChatMessage & { reactions?: string[] })[];
};

/** Bursts this recent may still get an answer, so what you did is not judged yet. */
const SETTLED = 21 * 86_400_000;

const madeUp = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);

export const AUTOMATED =
	/\b(reply|text|txt|send) (stop|end|quit)\b|\bstop to (opt.?out|unsubscribe|cancel|end)\b|\bdo not reply\b|\b(verification|security|one.time|login) (code|passcode)\b|\bmsg ?(&|and) ?data rates\b/i;

/** A chat you could never have answered. One you have written in is never counted as such. */
function unanswerable(chat: Source) {
	if (chat.messages.some((m) => m.fromMe)) return undefined;
	if (shortCode(chat.sender)) return 'short code';
	if (!chat.contact && chat.messages.some((m) => AUTOMATED.test(m.text))) return 'automated sender';
	return undefined;
}

/** The newest messages the app looks at when it judges a chat. */
const RECENT = 50;

/** What the app's rules (`automated.ts`) would have said as this burst arrived. */
function appSaysReply(chat: Source, burst: Burst) {
	if (chat.noReplies || chat.contact?.noReplies) return false;
	const until = chat.messages.filter((m) => m.at <= burst.at);
	if (chat.contact) return true;
	const wrote = until.some(answers) || !!chat.elsewhere?.some((at) => at <= burst.at);
	if (wrote) return true;
	const theirs = until.filter((m) => !m.fromMe && !isReaction(m)).slice(-RECENT);
	return !looksAutomated(
		chat.sender,
		theirs.map((m) => m.text)
	);
}

const hasContent = (burst: Burst) =>
	burst.messages.some((m) => m.text.trim() || m.attachments?.length);

function reactedTo(chat: Source, burst: Burst) {
	const until = burst.repliedAt ?? new Date(8.64e15);
	return (
		burst.messages.some((m) => (m as Source['messages'][number]).reactions?.length) ||
		chat.messages.some((m) => m.fromMe && isReaction(m) && m.at >= burst.at && m.at < until)
	);
}

export type Left = Record<
	| 'newer than 3 weeks'
	| 'only a call'
	| 'only a reaction'
	| 'nothing to read'
	| 'short code'
	| 'automated sender',
	number
>;

/** `asOf` is the newest moment the copy knows about. */
export function buildExamples(chats: Source[], asOf: Date) {
	const left: Left = {
		'newer than 3 weeks': 0,
		'only a call': 0,
		'only a reaction': 0,
		'nothing to read': 0,
		'short code': 0,
		'automated sender': 0
	};
	const all = chats.map((chat) => ({ chat, found: bursts(chat.messages, chat.elsewhere) }));
	/** Every burst of one person, across their chats. */
	const ofPerson = new Map<string, Burst[]>();
	for (const { chat, found } of all) {
		const key = chat.contact?.id ?? chat.id;
		const real = found.filter((b) => b.kind === 'message');
		ofPerson.set(key, [...(ofPerson.get(key) ?? []), ...real]);
	}

	const examples: Example[] = [];
	for (const { chat, found } of all) {
		const never = unanswerable(chat);
		for (const burst of found) {
			const reason: keyof Left | undefined =
				never ??
				(burst.kind === 'call'
					? 'only a call'
					: burst.kind === 'reaction'
						? 'only a reaction'
						: !hasContent(burst)
							? 'nothing to read'
							: asOf.getTime() - burst.at.getTime() < SETTLED
								? 'newer than 3 weeks'
								: undefined);
			const state = reason ? undefined : modelState(chat, burst.at);
			if (!state) {
				left[reason ?? 'nothing to read']++;
				continue;
			}
			const earlier = ofPerson
				.get(chat.contact?.id ?? chat.id)!
				.filter((b) => b.at < burst.startAt);
			const answered = earlier.filter((b) => b.repliedAt && b.repliedAt <= burst.at);
			const flag = chat.needsReplyAt;
			examples.push({
				id: madeUp(`${chat.id}\n${burst.at.toISOString()}`),
				person: madeUp(chat.contact?.id ?? chat.id),
				at: burst.at.toISOString(),
				channel: chat.channel,
				saved: !!chat.contact,
				muted: chat.noReplies || !!chat.contact?.noReplies,
				delaySeconds: burst.repliedAt
					? Math.round((burst.repliedAt.getTime() - burst.at.getTime()) / 1000)
					: null,
				flagged: !!flag && flag >= burst.startAt && flag <= burst.at,
				iReacted: reactedTo(chat, burst),
				personRate: earlier.length ? answered.length / earlier.length : null,
				personBursts: earlier.length,
				appSaysReply: appSaysReply(chat, burst),
				state
			});
		}
	}
	examples.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
	return { examples, left };
}

/** How much history there is to learn from. Counts only. */
export function coverage(chats: Source[]) {
	const messages = chats.flatMap((c) => c.messages);
	const theirs = (c: Source) => c.messages.some((m) => !m.fromMe && !isReaction(m));
	return {
		'chats with nothing stored': chats.filter((c) => !c.messages.length).length,
		'chats with nothing from them': chats.filter((c) => c.messages.length && !theirs(c)).length,
		'chats with something from them': chats.filter(theirs).length,
		'messages stored': messages.length,
		'of those, yours': messages.filter((m) => m.fromMe).length,
		'reaction lines': messages.filter(isReaction).length,
		'messages with a reaction on them': messages.filter((m) => m.reactions?.length).length
	};
}

/** The owner with the most conversations: there is only ever one with messages. */
async function ownerOf(db: Db) {
	const [row] = await db
		.select({ id: conversation.ownerId, n: count() })
		.from(conversation)
		.groupBy(conversation.ownerId)
		.orderBy(desc(count()))
		.limit(1);
	return row?.id;
}

/** Every one-to-one chat, ready for `buildExamples`. Reads only. */
export async function readChats(db: Db) {
	const ownerId = await ownerOf(db);
	if (!ownerId) {
		return { chats: [] as Source[], groups: 0, asOf: new Date(0), unfinished: 0 };
	}
	const people = new Map<string, Person>((await load(db, ownerId)).people.map((p) => [p.id, p]));
	const rows = await db.select().from(conversation).where(eq(conversation.ownerId, ownerId));
	const members = await db
		.select({
			conversationId: participant.conversationId,
			contactId: channelIdentity.contactId,
			confirmed: channelIdentity.confirmed,
			handle: channelIdentity.handle,
			name: channelIdentity.name
		})
		.from(participant)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId)
			)
		)
		.where(eq(participant.ownerId, ownerId))
		.orderBy(channelIdentity.id);

	let newest = 0;
	const chats: Source[] = [];
	for (const row of rows) {
		if (row.kind !== 'direct') continue;
		const here = members.filter((m) => m.conversationId === row.id);
		const linked = here.find((m) => m.confirmed && m.contactId && people.has(m.contactId));
		const found = await db
			.select()
			.from(message)
			.where(and(eq(message.ownerId, ownerId), eq(message.conversationId, row.id)))
			.orderBy(message.at, message.id);
		if (found.length) newest = Math.max(newest, found.at(-1)!.at.getTime());
		chats.push({
			id: row.id,
			channel: row.channel as Channel,
			contact: linked && people.get(linked.contactId!),
			sender: here[0]?.handle || here[0]?.name || row.title,
			needsReplyAt: row.needsReplyAt,
			noReplies: row.noReplies,
			messages: found.map((m) => ({
				at: m.at,
				fromMe: m.fromMe,
				text: m.text,
				reaction: m.reaction,
				reactions: m.reactions,
				attachments: m.attachments
			}))
		});
	}

	// What you said to the same contact on their other chats.
	const mine = new Map<string, { chat: string; at: Date }[]>();
	for (const chat of chats) {
		if (!chat.contact) continue;
		const said = chat.messages.filter(answers).map((m) => ({ chat: chat.id, at: m.at }));
		mine.set(chat.contact.id, [...(mine.get(chat.contact.id) ?? []), ...said]);
	}
	for (const chat of chats) {
		if (!chat.contact) continue;
		chat.elsewhere = mine
			.get(chat.contact.id)!
			.filter((m) => m.chat !== chat.id)
			.map((m) => m.at);
	}
	// Chats whose older messages the app has yet to fetch.
	const direct = new Set(chats.map((c) => c.id));
	const waiting = await db
		.select({ id: ingestState.conversationId })
		.from(ingestState)
		.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.backfill, 'more')));
	const unfinished = waiting.filter((w) => direct.has(w.id)).length;
	return { chats, groups: rows.length - chats.length, asOf: new Date(newest), unfinished };
}

/**
 * What the screens read from the message tables, in parts. The owner always comes from the
 * session. The only things a screen can change are how a conversation is marked (read, needing
 * a reply) and the answer to a link question.
 */
import {
	and,
	count,
	desc,
	eq,
	getTableColumns,
	inArray,
	isNotNull,
	ne,
	or,
	sql,
	type SQL,
	gt,
	asc,
	lte
} from 'drizzle-orm';
import { SAID, type ChatPage, type InboxPage, type InboxQuery } from '../inbox.ts';
import type { Mark, Marks, Tidy } from '../inbox.ts';
import { plainText, previewText } from '../plain.ts';
import { CALL_TAKEN, callTaken, isReaction } from '../rules.ts';
import { attachmentLine } from '../files.ts';
import { e164 } from '../handles.ts';
import { looksAutomated } from './classify/automated.ts';
import { judge, RULES } from './classify/reply.ts';
import { supportsReceipts } from '../channels.ts';
import {
	type Attachment,
	type Channel,
	type Conversation,
	type Draft,
	type Message,
	type Person,
	type Quote,
	type Receipt,
	type StoredAttachment
} from '../types.ts';
import type { MessageRef } from '../automations/runs.ts';
import type { Db } from './db/index.ts';
import {
	channelIdentity,
	conversation,
	ingestState,
	message,
	outbox,
	participant,
	replyDecision
} from './db/schema.ts';
import {
	listed as listedValues,
	nameRank,
	numbersOf,
	personName,
	says,
	termsFor,
	WHOLE,
	type Named,
	type Term
} from './search.ts';
import { activeBackend } from './backend/active.ts';
import { pausedChannels } from './channels.ts';
import { undoDecision } from './decisions.ts';

export const PAGE = 50;

type Row = typeof conversation.$inferSelect;

/**
 * Whether the rules take this one-to-one chat for an automated sender. One you have ever
 * written in, or taken a call on, is never taken for one. Whether it is a saved contact is
 * checked when the list is asked for, since that can change at any time.
 */
async function automatedChat(db: Db, row: Row, recent: { fromMe: boolean; text: string }[]) {
	const [wrote] = await db
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.ownerId, row.ownerId),
				eq(message.conversationId, row.id),
				eq(message.reaction, false),
				or(eq(message.fromMe, true), sql`${message.text} ~* ${CALL_TAKEN}`)
			)
		)
		.limit(1);
	if (wrote) return false;
	const [them] = await membersOf(db, row.ownerId, [row.id]);
	return looksAutomated(
		them?.handle || them?.name || row.title,
		recent.filter((m) => !m.fromMe).map((m) => m.text)
	);
}

/** As far back as the rules look for what waits. */
const RECENT = 50;

/**
 * Judges the chats that are waiting again. Run at every start, so rows stored before the rules,
 * or before a change to their wording, follow them.
 */
export async function judgeWaiting(db: Db) {
	const theySpokeLast = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.kind, 'direct'), eq(conversation.lastFromMe, false)));
	for (const row of theySpokeLast) {
		const recent = await db
			.select()
			.from(message)
			.where(
				and(
					eq(message.ownerId, row.ownerId),
					eq(message.conversationId, row.id),
					eq(message.reaction, false)
				)
			)
			.orderBy(desc(message.at), desc(message.id))
			.limit(RECENT);
		const judged = {
			...judge(row.channel as Channel, recent),
			automated: await automatedChat(db, row, recent)
		};
		if (judged.soon === row.soon && judged.automated === row.automated) {
			continue;
		}
		await db
			.update(conversation)
			.set(judged)
			.where(and(eq(conversation.ownerId, row.ownerId), eq(conversation.id, row.id)));
	}
}

/** Keeps the summary on a conversation in step with its messages. Older ones change nothing. */
export async function summarise(db: Db, ownerId: string, conversationId: string) {
	const mine = and(
		eq(message.ownerId, ownerId),
		eq(message.conversationId, conversationId),
		eq(message.reaction, false)
	);
	const newest = (extra?: SQL) =>
		db.select().from(message).where(and(mine, extra)).orderBy(desc(message.at), desc(message.id));
	const [last] = await newest().limit(1);
	const here = and(eq(conversation.ownerId, ownerId), eq(conversation.id, conversationId));
	if (!last) {
		// Nothing but reactions: keep the date, and drop what one of them left in the list.
		await db
			.update(conversation)
			.set({
				soon: null,
				automated: false,
				lastText: '',
				lastSenderId: null,
				lastFromMe: null,
				lastDeleted: false,
				theirLastAt: null
			})
			.where(and(here, isNotNull(conversation.lastFromMe)));
		await seeReactions(db, ownerId, conversationId);
		return;
	}
	const [theirs] = await newest(eq(message.fromMe, false)).limit(1);
	const [row] = await db.select().from(conversation).where(here);
	const recent = row?.kind === 'direct' ? await newest().limit(RECENT) : [];
	const judged =
		row?.kind === 'direct'
			? {
					...judge(row.channel as Channel, recent),
					automated: await automatedChat(db, row, recent)
				}
			: { soon: null, automated: false };
	await db
		.update(conversation)
		.set({
			lastMessageAt: last.at,
			// Attachments alone still need a line in the list.
			lastText: last.text.slice(0, 300) || attachmentLine(last.attachments),
			lastSenderId: last.senderId,
			lastFromMe: last.fromMe,
			lastDeleted: last.deleted,
			theirLastAt: theirs?.at ?? null,
			...judged
		})
		.where(here);
	await seeReactions(db, ownerId, conversationId);
}

/** Past this, a chat has plenty unread besides any reaction. */
const FEW = 50;

/**
 * Beeper counts a reaction written out as text as unread. Where that is all that is unread, the
 * chat counts as seen here. One its network calls a reaction has no such words, and is passed
 * over. "Marked unread" by you is left alone.
 */
async function seeReactions(db: Db, ownerId: string, conversationId: string) {
	const here = and(eq(conversation.ownerId, ownerId), eq(conversation.id, conversationId));
	const [row] = await db.select().from(conversation).where(here);
	const unread = row?.unreadCount ?? 0;
	if (!unread || unread > FEW) return;
	const theirs = await db
		.select({ text: message.text, reaction: message.reaction })
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				eq(message.fromMe, false)
			)
		)
		.orderBy(desc(message.at), desc(message.id))
		.limit(unread + FEW);
	const counted = theirs
		.filter((m) => !m.reaction || isReaction({ text: m.text }))
		.slice(0, unread);
	if (counted.length < unread || !counted.every((m) => isReaction({ text: m.text }))) return;
	await db
		.update(conversation)
		.set({ seenAt: sql`${conversation.lastMessageAt}` })
		.where(here);
}

/** Anything worded as a reaction starts like this. `isReaction` has the last word. */
const MAYBE_REACTION = '(reacted|liked|loved|laughed at|emphasi[sz]ed) ';

/**
 * Marks reactions written out as text that were stored as ordinary messages, and puts their
 * conversations' summaries right. Run at every start: a second run finds nothing to do.
 */
export async function markWrittenReactions(db: Db) {
	const maybe = await db
		.select({
			ownerId: message.ownerId,
			conversationId: message.conversationId,
			id: message.id,
			text: message.text
		})
		.from(message)
		.where(and(eq(message.reaction, false), sql`${message.text} ~* ${MAYBE_REACTION}`));
	const chats = Map.groupBy(
		maybe.filter((m) => isReaction({ text: m.text })),
		(m) => JSON.stringify([m.ownerId, m.conversationId])
	);
	for (const found of chats.values()) {
		const [{ ownerId, conversationId }] = found;
		// Together, so a stop halfway leaves the chat to be found again.
		await db.transaction(async (tx) => {
			await tx
				.update(message)
				.set({ reaction: true })
				.where(
					and(
						eq(message.ownerId, ownerId),
						eq(message.conversationId, conversationId),
						inArray(
							message.id,
							found.map((m) => m.id)
						)
					)
				);
			await summarise(tx, ownerId, conversationId);
		});
	}
}

const isUnread = sql<boolean>`(${conversation.markedUnread} or (${conversation.unreadCount} > 0
	and (${conversation.seenAt} is null or ${conversation.lastMessageAt} > ${conversation.seenAt})))`;

/** The people in a conversation, with their linked contact if there is one. */
const members = sql`from participant pa
	join channel_identity i on i.owner_id = pa.owner_id and i.id = pa.identity_id
	left join person p on p.owner_id = i.owner_id and p.id = i.contact_id and i.confirmed
	where pa.owner_id = ${conversation.ownerId} and pa.conversation_id = ${conversation.id}`;

/** Every conversation with something in it. */
const listed = (ownerId: string) =>
	and(eq(conversation.ownerId, ownerId), isNotNull(conversation.lastMessageAt))!;

/**
 * Not everyone in it is archived. Your own screens list those chats too, so none goes missing.
 * Agents, automations and notifications leave them out.
 */
const someoneActive = sql`not coalesce((select bool_and(p.data->>'archivedAt' is not null) ${members}), false)`;

/** You asked for a reply, and nothing has been said since. */
const flagged = sql`coalesce(${conversation.lastMessageAt} <= ${conversation.needsReplyAt}, false)`;

/**
 * Since a moment, you wrote to the same contact on another one-to-one chat, or
 * talked with them on a call there. Never true of a group.
 */
const answeredElsewhereSince = (since: SQL) => sql`exists (select 1 from participant pa
	join channel_identity i on i.owner_id = pa.owner_id and i.id = pa.identity_id and i.confirmed
	join channel_identity oi
		on oi.owner_id = i.owner_id and oi.contact_id = i.contact_id and oi.confirmed
	join participant op on op.owner_id = oi.owner_id and op.identity_id = oi.id
	join conversation oc on oc.owner_id = op.owner_id and oc.id = op.conversation_id
		and oc.kind = 'direct' and oc.id <> ${conversation.id}
	join message m on m.owner_id = oc.owner_id and m.conversation_id = oc.id
		and (m.from_me or m.text ~* ${CALL_TAKEN})
		and not m.reaction and m.at > ${since}
	where pa.owner_id = ${conversation.ownerId} and pa.conversation_id = ${conversation.id}
		and ${conversation.kind} = 'direct')`;

/** The same since the newest thing here. */
const answeredElsewhere = answeredElsewhereSince(sql`${conversation.lastMessageAt}`);

/** At least one scheduled message is pending in this conversation. */
const hasScheduled = sql`exists (select 1 from ${outbox} o
	where o.owner_id = ${conversation.ownerId}
		and o.conversation_id = ${conversation.id}
		and o.state = 'scheduled')`;

/**
 * A pending scheduled message (or one being handed to Beeper) in this chat, or in another
 * one-to-one chat with the same contact, scheduled for or after their newest message here.
 */
const answeredBySchedule = sql`(exists (select 1 from ${outbox} o
	where o.owner_id = ${conversation.ownerId}
		and o.conversation_id = ${conversation.id}
		and o.state in ('scheduled', 'sending')
		and greatest(coalesce(o.their_at, o.created_at), o.created_at) >= ${conversation.lastMessageAt})
	or exists (select 1 from participant pa
		join channel_identity i on i.owner_id = pa.owner_id and i.id = pa.identity_id and i.confirmed
		join channel_identity oi
			on oi.owner_id = i.owner_id and oi.contact_id = i.contact_id and oi.confirmed
		join participant op on op.owner_id = oi.owner_id and op.identity_id = oi.id
		join conversation oc on oc.owner_id = op.owner_id and oc.id = op.conversation_id
			and oc.kind = 'direct' and oc.id <> ${conversation.id}
		join ${outbox} o on o.owner_id = oc.owner_id and o.conversation_id = oc.id
			and o.state in ('scheduled', 'sending')
			and o.created_at >= ${conversation.lastMessageAt}
		where pa.owner_id = ${conversation.ownerId} and pa.conversation_id = ${conversation.id}
			and ${conversation.kind} = 'direct'))`;

/** Which of these conversations have been answered elsewhere or by a pending scheduled reply. */
async function answeredOnes(db: Db, ownerId: string, ids: string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const found = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.ownerId, ownerId),
				inArray(conversation.id, ids),
				or(answeredElsewhere, answeredBySchedule)
			)
		);
	return new Set(found.map((c) => c.id));
}

/**
 * Whether you have answered this chat since `since`: a message or a call that connected here, a
 * send not read back yet, or being in touch with the same contact elsewhere. A reaction is not
 * an answer.
 */
export async function repliedSince(
	db: Db,
	ownerId: string,
	conversationId: string,
	since: Date
): Promise<boolean> {
	const [here] = await db
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				gt(message.at, since),
				eq(message.reaction, false),
				or(eq(message.fromMe, true), sql`${message.text} ~* ${CALL_TAKEN}`)
			)
		)
		.limit(1);
	if (here) return true;
	const [sent] = await db
		.select({ id: outbox.id })
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				eq(outbox.conversationId, conversationId),
				gt(outbox.createdAt, since),
				inArray(outbox.state, ['scheduled', 'sending', 'sent', 'unknown'])
			)
		)
		.limit(1);
	if (sent) return true;
	// Not `answeredElsewhere`: a chat's summary may not yet have the message being asked about.
	const [elsewhere] = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(
			and(
				eq(conversation.ownerId, ownerId),
				eq(conversation.id, conversationId),
				answeredElsewhereSince(sql`${since.toISOString()}::timestamptz`)
			)
		);
	return !!elsewhere;
}

/** Whether they have written in this chat since `since`. */
export async function writtenSince(
	db: Db,
	ownerId: string,
	conversationId: string,
	since: Date
): Promise<boolean> {
	const [found] = await db
		.select({ id: message.id })
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				gt(message.at, since),
				eq(message.fromMe, false),
				eq(message.reaction, false),
				eq(message.deleted, false)
			)
		)
		.limit(1);
	return !!found;
}

/** How many messages have come since your last one here: what a suggested reply answers. */
export async function sinceYourReply(
	db: Db,
	ownerId: string,
	conversationId: string
): Promise<number> {
	const [row] = await db
		.select({ n: sql<number>`count(*)`.mapWith(Number) })
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				eq(message.conversationId, conversationId),
				sql`${message.at} > coalesce((select max(m.at) from message m
					where m.owner_id = ${ownerId} and m.conversation_id = ${conversationId}
					and m.from_me and not m.reaction), '-infinity'::timestamptz)`
			)
		);
	return row?.n ?? 0;
}

/** Which of these conversations have a pending scheduled message. */
async function scheduledOnes(db: Db, ownerId: string, ids: string[]): Promise<Set<string>> {
	if (!ids.length) return new Set();
	const found = await db
		.selectDistinct({ id: outbox.conversationId })
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				inArray(outbox.conversationId, ids),
				eq(outbox.state, 'scheduled')
			)
		);
	return new Set(found.map((c) => c.id));
}

/** The next message waiting to go in each of these conversations. */
async function nextScheduled(db: Db, ownerId: string, ids: string[]) {
	if (!ids.length) return new Map<string, { text: string; at: Date }>();
	const found = await db
		.selectDistinctOn([outbox.conversationId], {
			id: outbox.conversationId,
			text: outbox.text,
			at: outbox.wantedAt
		})
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				inArray(outbox.conversationId, ids),
				eq(outbox.state, 'scheduled')
			)
		)
		.orderBy(outbox.conversationId, outbox.wantedAt);
	return new Map(found.map((m) => [m.id, { text: m.text, at: m.at! }]));
}

/** How long a "how soon" is worth showing, after their newest message. */
const FRESH = { now: 86_400_000, day: 2 * 86_400_000 };

/**
 * A chat you flagged, or one where someone else spoke last (and not by a call you took or, one
 * to one, as what looks like an automated sender) and nothing says it can
 * be left. One to one, you must also not have been in touch with them elsewhere since. `shape`
 * says the same for one row, apart from the contact's own setting, which the screen already has.
 */
const waiting = () =>
	and(
		// A switched-off channel is not read, so nothing on it waits until it is on again.
		sql`not exists (select 1 from channel_setting cs where cs.owner_id = ${conversation.ownerId}
			and cs.channel = ${conversation.channel} and not cs.enabled)`,
		or(
			flagged,
			and(
				eq(conversation.lastFromMe, false),
				sql`${conversation.lastText} !~* ${CALL_TAKEN}`,
				// A saved contact is never taken for a machine.
				sql`(not ${conversation.automated} or ${conversation.expectReplies}
				or exists (select 1 ${members} and p.id is not null))`,
				eq(conversation.noReplies, false),
				sql`(${conversation.noReplyAt} is null
				or ${conversation.lastMessageAt} > ${conversation.noReplyAt})`,
				// A contact's own setting is about writing to them, not about their groups.
				sql`(${conversation.kind} = 'group'
				or not exists (select 1 ${members} and p.data->>'noReplies' = 'true'))`,
				sql`not ${answeredElsewhere}`,
				sql`not ${answeredBySchedule}`
			)
		)
	)!;

/** A LIKE pattern for text anywhere, with its wildcards taken as written. */
export const like = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

const chatNames = sql`concat_ws(' ', ${conversation.title},
	(select string_agg(concat_ws(' ', i.name, ${personName}), ' ') ${members}))`;

/**
 * The title and every name of everyone in the chat, then their addresses and numbers. The number
 * a handle stands for is there too, when the handle is written some other way.
 */
const chatFields: Named = {
	names: sql`search_text(${chatNames})`,
	other: sql`search_text(coalesce((select string_agg(concat_ws(' ', i.handle,
		${listedValues('emails', 'value')}), ' ') ${members}), ''))`,
	digits: sql`coalesce((select string_agg(concat_ws(' ',
		regexp_replace(i.handle, '[^0-9]', '', 'g'),
		case when i.normalised like '+%' then substr(i.normalised, 2) end,
		${numbersOf('phones', 'value')}, ${numbersOf('phones', 'e164')}), ' ') ${members}), '')`
};

const titled: Named = {
	names: sql`search_text(coalesce(${conversation.title}, ''))`,
	other: sql`''`,
	digits: sql`''`
};

/**
 * How each term fits the chat's names (`t0`, …) and its title alone (`g0`, …), worked out once
 * for each chat. `offset 0` stops Postgres repeating it.
 */
const inNames = (terms: Term[]) =>
	sql`lateral (select ${sql.join(
		terms.flatMap((term, i) => [
			sql`${nameRank(chatFields, term)} as ${sql.raw(`t${i}`)}`,
			sql`${nameRank(titled, term)} as ${sql.raw(`g${i}`)}`
		]),
		sql`, `
	)} offset 0) names`;

/** A message has every word the names do not. */
const theRest = (terms: Term[]) => {
	const text = {
		raw: sql`message.text`,
		said: sql`message.search_text`,
		words: sql`message.search_words`
	};
	return and(
		...terms.map(
			(term, i) => sql`(${sql.raw(`names.t${i}`)} is not null or ${says(text, term.text)})`
		)
	)!;
};

/** Every word is in the chat's names. */
const allNamed = (terms: Term[]) =>
	sql.raw(terms.map((_, i) => `names.t${i} is not null`).join(' and '));

/**
 * Lowest first: the person, then a group by its title, then a group by who is in it, then a
 * chat with some of the words in its names and the rest in a message, then one that only
 * mentions them. In the name ranks, whole words come before anything looser.
 */
function ranked(terms: Term[]): SQL<number> {
	const direct = sql`${conversation.kind} = 'direct'`;
	const group = sql`${conversation.kind} <> 'direct'`;
	const all = (column: 't' | 'g', test: string) =>
		sql.raw(terms.map((_, i) => `names.${column}${i} ${test}`).join(' and '));
	const whole = `= ${WHOLE}`;
	const any = sql.raw(terms.map((_, i) => `names.t${i} is not null`).join(' or '));
	return sql<number>`(case
		when ${direct} and ${all('t', whole)} then 0
		when ${direct} and ${allNamed(terms)} then 1
		when ${group} and ${all('g', whole)} then 2
		when ${group} and ${all('g', 'is not null')} then 3
		when ${group} and ${all('t', whole)} then 4
		when ${group} and ${allNamed(terms)} then 5
		when ${any} then ${sql.raw(String(SAID))}
		else ${sql.raw(String(SAID + 1))} end)`;
}

function matching(query: InboxQuery, terms: Term[]): SQL[] {
	const found: SQL[] = [];
	if (query.kind !== 'all') found.push(eq(conversation.kind, query.kind));
	if (query.channel !== 'all') found.push(eq(conversation.channel, query.channel));
	if (query.unread) found.push(isUnread);
	if (query.unanswered) found.push(waiting());
	if (query.scheduled) found.push(hasScheduled);
	// Drafts live on the screen, so it says which conversations have one.
	if (query.only) {
		found.push(query.only.length ? inArray(conversation.id, query.only) : sql`false`);
	}
	if (query.written) {
		found.push(
			query.written.length
				? or(inArray(conversation.id, query.written), hasScheduled)!
				: hasScheduled
		);
	}
	if (terms.length) {
		found.push(sql`(${allNamed(terms)}
			or exists (select 1 from message
				where message.owner_id = ${conversation.ownerId}
				and message.conversation_id = ${conversation.id} and not message.deleted
				and not message.reaction and ${theRest(terms)}))`);
	}
	return found;
}

type Member = {
	conversationId: string;
	identityId: string;
	contactId: string | null;
	confirmed: boolean;
	name: string;
	handle: string;
	candidates: string[];
};

const membersOf = (db: Db, ownerId: string, ids: string[]): Promise<Member[]> =>
	ids.length
		? db
				.select({
					conversationId: participant.conversationId,
					identityId: channelIdentity.id,
					contactId: channelIdentity.contactId,
					confirmed: channelIdentity.confirmed,
					name: channelIdentity.name,
					handle: channelIdentity.handle,
					candidates: channelIdentity.candidates
				})
				.from(participant)
				.innerJoin(
					channelIdentity,
					and(
						eq(channelIdentity.ownerId, participant.ownerId),
						eq(channelIdentity.id, participant.identityId)
					)
				)
				.where(and(eq(participant.ownerId, ownerId), inArray(participant.conversationId, ids)))
				.orderBy(channelIdentity.id)
		: Promise.resolve([]);

function shape(
	row: Row,
	all: Member[],
	answered: Set<string>,
	scheduled: Set<string>,
	paused: Set<string>,
	owns: (accountId: string) => boolean = () => true
): Conversation {
	const here = all.filter((m) => m.conversationId === row.id);
	const linked = (m: Member) => m.confirmed && m.contactId;
	const asked = !!row.needsReplyAt && row.needsReplyAt >= row.lastMessageAt!;
	const automated =
		row.kind === 'direct' && row.automated && !row.expectReplies && !here.some(linked);
	const unanswered =
		!paused.has(row.channel) &&
		(asked ||
			(row.lastFromMe === false &&
				!automated &&
				!callTaken(row.lastText) &&
				!answered.has(row.id) &&
				!(row.noReplyAt && row.noReplyAt >= row.lastMessageAt!)));
	// "Today" in a message stops meaning much a day later, so the mark lapses by itself.
	const soon =
		unanswered && row.soon && Date.now() - +row.lastMessageAt! < FRESH[row.soon]
			? row.soon
			: undefined;
	return {
		id: row.id,
		channel: row.channel as Channel,
		kind: row.kind,
		...(row.voiceSeconds && { voiceSeconds: row.voiceSeconds }),
		title: row.title || here[0]?.name || here[0]?.handle || 'Unknown',
		...(row.kind === 'direct' && { handle: here[0]?.handle }),
		participantIds: [...new Set(here.flatMap((m) => linked(m) || []))],
		unknown: here
			.filter((m) => !linked(m))
			.map((m) => ({
				identityId: m.identityId,
				name: m.name || m.handle,
				handle: m.handle,
				candidates: m.candidates
			})),
		...(!owns(row.accountId) && { away: true }),
		unread:
			row.markedUnread ||
			(row.unreadCount > 0 && (!row.seenAt || (row.lastMessageAt ?? 0) > row.seenAt)),
		unanswered,
		...(scheduled.has(row.id) && { scheduled: true }),
		...(soon && { soon }),
		...(row.priorityAt &&
			row.lastMessageAt &&
			row.priorityAt >= row.lastMessageAt && { priority: true }),
		// Only while it is still about the newest message.
		...(row.ruleMark &&
			row.lastMessageAt &&
			new Date(row.ruleMark.messageAt) >= row.lastMessageAt && {
				ruleMark: {
					ruleId: row.ruleMark.ruleId,
					ruleName: row.ruleMark.ruleName,
					runId: row.ruleMark.runId,
					at: new Date(row.ruleMark.at)
				}
			}),
		...(automated && { automated }),
		flagged: asked,
		noReplies: row.noReplies,
		lastAt: row.lastMessageAt ?? undefined,
		theirAt: row.theirLastAt ?? undefined
	};
}

/** Who sent each message, as the screens know them. */
async function senders(db: Db, ownerId: string, ids: (string | null)[]) {
	const wanted = [...new Set(ids.filter((id) => id !== null))];
	const found = wanted.length
		? await db
				.select()
				.from(channelIdentity)
				.where(and(eq(channelIdentity.ownerId, ownerId), inArray(channelIdentity.id, wanted)))
		: [];
	const byId = new Map(found.map((i) => [i.id, i]));
	return (id: string | null, fromMe: boolean) => {
		if (fromMe) return { senderId: 'me' };
		const who = id ? byId.get(id) : undefined;
		return {
			senderId: (who?.confirmed && who.contactId) || id || '',
			senderName: who?.name || who?.handle
		};
	};
}

/**
 * One part of the Messages list: newest first, or closest first while searching.
 * `archived` is for your own screen.
 */
export async function inbox(
	db: Db,
	ownerId: string,
	query: InboxQuery,
	{ archived = false } = {}
): Promise<InboxPage> {
	const base = archived ? listed(ownerId) : and(listed(ownerId), someoneActive)!;
	const terms = await termsFor(db, ownerId, query.search);
	const wanted = matching(query, terms);
	const limit = Math.min(query.limit ?? PAGE, 500);
	// The open conversation stays listed: reading it must not make it jump away.
	const filters =
		wanted.length && query.open
			? or(and(...wanted), eq(conversation.id, query.open))
			: and(...wanted);
	const rank = terms.length ? ranked(terms) : undefined;
	let before = query.before
		? sql`(${conversation.lastMessageAt}, ${conversation.id})
			< (${query.before.at.toISOString()}::timestamptz, ${query.before.id})`
		: undefined;
	if (before && rank) {
		const last = query.before!.rank ?? 0;
		before = sql`(${rank} > ${last} or (${rank} = ${last} and ${before}))`;
	}
	// While searching, every query of conversations needs what its names matched.
	const names = terms.length ? inNames(terms) : sql`(select 1) names`;
	const rows = await db
		.select({ ...getTableColumns(conversation), rank: rank ?? sql<null>`null` })
		.from(conversation)
		.innerJoin(names, sql`true`)
		.where(and(base, filters, before))
		.orderBy(...(rank ? [rank] : []), desc(conversation.lastMessageAt), desc(conversation.id))
		.limit(limit + 1);
	const more = rows.length > limit;
	const page = rows.slice(0, limit);
	const ids = page.map((r) => r.id);

	// A chat found by its name shows its newest message, not one that happens to say the name.
	const said = page.filter((r) => (r.rank ?? 0) >= SAID).map((r) => r.id);
	const hits = said.length
		? await db
				.selectDistinctOn([message.conversationId], getTableColumns(message))
				.from(message)
				.innerJoin(
					conversation,
					and(
						eq(conversation.ownerId, message.ownerId),
						eq(conversation.id, message.conversationId)
					)
				)
				.innerJoin(names, sql`true`)
				.where(
					and(
						eq(message.ownerId, ownerId),
						inArray(message.conversationId, said),
						eq(message.deleted, false),
						eq(message.reaction, false),
						theRest(terms)
					)
				)
				.orderBy(message.conversationId, desc(message.at))
		: [];
	const hit = new Map(hits.map((m) => [m.conversationId, m]));

	const people = await membersOf(db, ownerId, ids);
	const answered = await answeredOnes(db, ownerId, ids);
	const scheduled = await scheduledOnes(db, ownerId, ids);
	const paused = await pausedChannels(db, ownerId);
	const sender = await senders(db, ownerId, [
		...page.map((r) => r.lastSenderId),
		...hits.map((m) => m.senderId)
	]);

	const waitingToGo =
		query.written || query.scheduled ? await nextScheduled(db, ownerId, ids) : undefined;

	const countWhere = async (...extra: (SQL | undefined)[]) =>
		(
			await db
				.select({ n: count() })
				.from(conversation)
				.innerJoin(names, sql`true`)
				.where(and(base, ...extra))
		)[0].n;
	const all = await countWhere();
	const total = wanted.length ? await countWhere(...wanted) : all;
	const channels = await db
		.selectDistinct({ channel: conversation.channel })
		.from(conversation)
		.where(eq(conversation.ownerId, ownerId));
	const [last] = await db
		.select()
		.from(ingestState)
		.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.conversationId, '')));

	return {
		rows: page.map((row) => {
			const found = hit.get(row.id);
			const shown = found
				? {
						...sender(found.senderId, found.fromMe),
						text: plainText(found.text),
						at: found.at,
						deleted: false
					}
				: {
						...(row.lastFromMe === null
							? { senderId: '' }
							: sender(row.lastSenderId, row.lastFromMe)),
						text: row.lastFromMe === null ? '' : previewText(row.lastText),
						at: row.lastMessageAt!,
						deleted: row.lastDeleted
					};
			return {
				conversation: shape(row, people, answered, scheduled, paused),
				message: shown,
				/** Only the date of last contact is kept. */
				dateOnly: row.lastFromMe === null,
				...(row.rank !== null && { rank: row.rank }),
				...(waitingToGo?.has(row.id) && { scheduled: waitingToGo.get(row.id) })
			};
		}),
		more,
		total,
		all,
		channels: channels.map((c) => c.channel as Channel),
		trouble: last?.lastError ?? undefined
	};
}

export type ChatQuery = {
	/** One contact's history, or one conversation. */
	person?: string;
	conversation?: string;
	/** Show just these of the person's conversations: one channel's. */
	only?: string[];
	before?: { at: Date; id: string };
	limit?: number;
};

/** Without where Beeper keeps it: a screen asks this server for the file by its message. */
const forScreen = ({ id: _id, url: _url, posterUrl, ...file }: StoredAttachment): Attachment => ({
	...file,
	...(posterUrl && { poster: true })
});

/** The newest messages, or the ones before a place already reached. */
export async function chat(db: Db, ownerId: string, query: ChatQuery): Promise<ChatPage> {
	const theirs = query.person
		? sql`exists (select 1 ${members} and p.id = ${query.person})`
		: eq(conversation.id, query.conversation ?? '');
	const rows = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), theirs))
		.orderBy(sql`${conversation.lastMessageAt} desc nulls last`, conversation.id);
	const people = await membersOf(
		db,
		ownerId,
		rows.map((r) => r.id)
	);

	const paused = await pausedChannels(db, ownerId);
	const source = await activeBackend(db, ownerId);
	const rowIds = rows.map((r) => r.id);
	const answered = await answeredOnes(db, ownerId, rowIds);
	const scheduled = await scheduledOnes(db, ownerId, rowIds);

	// A group's messages never mix into a person's history.
	const from = rows
		.filter((r) => (query.only ? query.only.includes(r.id) : !query.person || r.kind === 'direct'))
		.map((r) => r.id);
	const limit = Math.min(query.limit ?? PAGE, 500);
	const before = query.before
		? sql`(${message.at}, ${message.id})
			< (${query.before.at.toISOString()}::timestamptz, ${query.before.id})`
		: undefined;
	const found = from.length
		? await db
				.select()
				.from(message)
				.where(and(eq(message.ownerId, ownerId), inArray(message.conversationId, from), before))
				.orderBy(desc(message.at), desc(message.id))
				.limit(limit + 1)
		: [];
	const older = found.length > limit;
	const page = found.slice(0, limit).reverse();
	const sender = await senders(
		db,
		ownerId,
		page.map((m) => m.senderId)
	);

	// What each reply answers: from this page where it is there, otherwise looked up.
	const wanted = [...new Set(page.flatMap((m) => (m.replyToId ? [m.replyToId] : [])))];
	const quoted = new Map<string, typeof message.$inferSelect>();
	for (const m of page) quoted.set(`${m.conversationId}\n${m.id}`, m);
	const missing = wanted.filter((id) => !page.some((m) => m.id === id));
	if (missing.length) {
		const more = await db
			.select()
			.from(message)
			.where(
				and(
					eq(message.ownerId, ownerId),
					inArray(message.conversationId, from),
					inArray(message.id, missing)
				)
			);
		for (const m of more) quoted.set(`${m.conversationId}\n${m.id}`, m);
	}
	const quoter = await senders(
		db,
		ownerId,
		[...quoted.values()].map((q) => q.senderId)
	);
	const quoteOf = (m: (typeof page)[number]): Quote | undefined => {
		if (!m.replyToId) return undefined;
		const q = quoted.get(`${m.conversationId}\n${m.replyToId}`);
		if (!q) return { id: m.replyToId, mine: false, text: '' };
		const who = q.fromMe ? undefined : quoter(q.senderId, false);
		return {
			id: q.id,
			mine: q.fromMe,
			...(who && { senderId: who.senderId }),
			...(who?.senderName && { senderName: who.senderName }),
			text: q.deleted ? '' : previewText(q.text).slice(0, 200) || attachmentLine(q.attachments),
			...(q.deleted && { deleted: true })
		};
	};

	const byChat = new Map(rows.map((r) => [r.id, r]));
	// Anything they wrote after your message shows they have seen it.
	const receipt = (m: (typeof page)[number]): Receipt | undefined => {
		const c = byChat.get(m.conversationId);
		if (!m.fromMe || m.reaction || !c || c.kind !== 'direct' || !supportsReceipts(c.channel)) {
			return undefined;
		}
		if (c.theirLastAt && c.theirLastAt > m.at) return 'read';
		return m.receipt ?? 'sent';
	};

	return {
		conversations: rows.map((r) =>
			// Practice chats are nobody's to send in, and the screen already says so.
			shape(r, people, answered, scheduled, paused, (id) => id === 'practice' || source.owns(id))
		),
		messages: page.map((m): Message => ({
			id: m.id,
			conversationId: m.conversationId,
			...sender(m.senderId, m.fromMe),
			text: plainText(m.text),
			at: m.at,
			...(m.reaction && { reaction: true }),
			...(m.reactions.length && { reactions: m.reactions }),
			...(m.myReactions.length && { myReactions: m.myReactions }),
			...(m.replyToId && { replyTo: quoteOf(m) }),
			...(receipt(m) && { receipt: receipt(m) }),
			...(m.edited && { edited: true }),
			...(m.deleted && { deleted: true }),
			...(m.attachments.length && { attachments: m.attachments.map(forScreen) })
		})),
		older,
		source: source.id
	};
}

/**
 * The messages behind ids kept by a run or an item, oldest first. One that is gone is left out.
 * Text is only ever resolved here, for whoever is looking now.
 */
export async function messagesByRef(db: Db, ownerId: string, refs: MessageRef[]) {
	if (!refs.length) return [];
	const rows = await db
		.select()
		.from(message)
		.where(
			and(
				eq(message.ownerId, ownerId),
				or(
					...refs.map((r) =>
						and(eq(message.conversationId, r.conversationId), eq(message.id, r.id))
					)
				)
			)
		)
		.orderBy(asc(message.at), asc(message.id));
	return lines(db, ownerId, rows);
}

/**
 * A chat as it stood when something was made from it: around its source messages, or the last few
 * before then. Nothing newer than `until` is shown.
 */
export async function messagesAround(
	db: Db,
	ownerId: string,
	{ conversationId, ids, until }: { conversationId: string; ids: string[]; until: Date }
) {
	const here = and(
		eq(message.ownerId, ownerId),
		eq(message.conversationId, conversationId),
		eq(message.reaction, false)
	);
	const sources = ids.length
		? await db
				.select()
				.from(message)
				.where(
					and(
						eq(message.ownerId, ownerId),
						eq(message.conversationId, conversationId),
						inArray(message.id, ids)
					)
				)
				.orderBy(asc(message.at), asc(message.id))
		: [];
	const upTo = lte(message.at, until);
	const newest = (where: SQL | undefined, limit: number) =>
		db
			.select()
			.from(message)
			.where(and(here, upTo, where))
			.orderBy(desc(message.at), desc(message.id))
			.limit(limit);
	const [first, last] = [sources[0], sources.at(-1)];
	const rows = first
		? [
				...(
					await newest(
						sql`(${message.at}, ${message.id}) < (${first.at.toISOString()}::timestamptz, ${first.id})`,
						3
					)
				).reverse(),
				// Everything from the first source to the last, so no gap reads as one exchange.
				...(await db
					.select()
					.from(message)
					.where(
						and(
							here,
							sql`(${message.at}, ${message.id}) >= (${first.at.toISOString()}::timestamptz, ${first.id})`,
							sql`(${message.at}, ${message.id}) <= (${last!.at.toISOString()}::timestamptz, ${last!.id})`
						)
					)
					.orderBy(asc(message.at), asc(message.id))
					.limit(30)),
				...(await db
					.select()
					.from(message)
					.where(
						and(
							here,
							upTo,
							sql`(${message.at}, ${message.id}) > (${last!.at.toISOString()}::timestamptz, ${last!.id})`
						)
					)
					.orderBy(asc(message.at), asc(message.id))
					.limit(3))
			]
		: (await newest(undefined, 5)).reverse();
	return {
		messages: await lines(db, ownerId, rows),
		/** A source message it had is not there any more. */
		missing: sources.length < ids.length
	};
}

/** Enough of each message to quote it. */
async function lines(
	db: Db,
	ownerId: string,
	rows: (typeof message.$inferSelect)[]
): Promise<Message[]> {
	const sender = await senders(
		db,
		ownerId,
		rows.map((m) => m.senderId)
	);
	return rows.map((m) => ({
		id: m.id,
		conversationId: m.conversationId,
		...sender(m.senderId, m.fromMe),
		text: m.deleted ? '' : plainText(m.text) || attachmentLine(m.attachments),
		at: m.at,
		...(m.deleted && { deleted: true })
	}));
}

/**
 * What was on screen has been read here, and says which of these chats were unread until now.
 * Telling the message source is for the caller (`syncRead` in `outbox.ts`).
 */
export async function markSeen(db: Db, ownerId: string, ids: string[]): Promise<string[]> {
	if (!ids.length) return [];
	const unread = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), inArray(conversation.id, ids), isUnread));
	await db
		.update(conversation)
		.set({ seenAt: sql`${conversation.lastMessageAt}`, markedUnread: false })
		.where(
			and(
				eq(conversation.ownerId, ownerId),
				inArray(conversation.id, ids),
				or(ne(conversation.unreadCount, 0), eq(conversation.markedUnread, true))
			)
		);
	return unread.map((row) => row.id);
}

const one = (ownerId: string, id: string) =>
	and(eq(conversation.ownerId, ownerId), eq(conversation.id, id));

/**
 * Writes down what you said about these chats and what was showing for each, so call it before
 * the change.
 */
async function logDecisions(
	db: Db,
	ownerId: string,
	ids: string[],
	action: 'noReply' | 'needsReply' | 'never' | 'expect',
	how: 'tap' | 'bulk' = 'tap'
) {
	if (!ids.length) return;
	const contact = sql`select p.id ${members} and p.id is not null limit 1`;
	const direct = sql`${conversation.kind} = 'direct'`;
	await db.execute(sql`insert into ${replyDecision} (owner_id, action, how, conversation_id,
			contact_id, message_at, channel, kind, saved, tier, showed_waiting, automated, soon, rules)
		select ${conversation.ownerId}, ${action}::text, ${how}::text, ${conversation.id},
			case when ${direct} then (${contact}) end,
			${conversation.lastMessageAt}, ${conversation.channel}, ${conversation.kind},
			case when ${direct} then exists (${contact}) end,
			case when ${direct}
				then (select p.data->>'tier' ${members} and p.id is not null limit 1) end,
			coalesce(${waiting()}, false), ${conversation.automated}, ${conversation.soon},
			${RULES}::int
		from ${conversation}
		where ${and(eq(conversation.ownerId, ownerId), inArray(conversation.id, ids))}`);
}

/**
 * Marks conversations, and says how each was before. `at` is the newest message the screen
 * had, so one that arrived since is still unread or waiting.
 */
export async function mark(
	db: Db,
	ownerId: string,
	action: Mark,
	targets: { id: string; at: Date }[]
): Promise<Marks[]> {
	const before: Marks[] = [];
	for (const { id, at } of targets) {
		const [row] = await db.select().from(conversation).where(one(ownerId, id));
		if (!row) continue;
		const { seenAt, markedUnread, noReplyAt, needsReplyAt } = row;
		before.push({ id, seenAt, markedUnread, noReplyAt, needsReplyAt });
		if (action === 'noReply' || action === 'needsReply') {
			await logDecisions(db, ownerId, [id], action);
		}
		const set = {
			read: { seenAt: at, markedUnread: false },
			unread: { markedUnread: true },
			noReply: { noReplyAt: at, needsReplyAt: null, ruleMark: null },
			needsReply: { noReplyAt: null, needsReplyAt: at, ruleMark: null }
		}[action];
		await db.update(conversation).set(set).where(one(ownerId, id));
	}
	return before;
}

/** Undo: puts the marks back as they were. */
export async function restoreMarks(db: Db, ownerId: string, marks: Marks[]) {
	for (const { id, ...was } of marks) {
		const [row] = await db.select().from(conversation).where(one(ownerId, id));
		if (!row) continue;
		const changes = (['noReplyAt', 'needsReplyAt'] as const).some(
			(mark) => row[mark]?.getTime() !== (was[mark] ? new Date(was[mark]).getTime() : undefined)
		);
		if (changes) {
			const here = eq(replyDecision.conversationId, id);
			await undoDecision(db, ownerId, here, ['noReply', 'needsReply']);
		}
		await db.update(conversation).set(was).where(one(ownerId, id));
	}
}

/** Old chats a tidy would change. What you marked by hand is left as you set it. */
function old(ownerId: string, action: Tidy, days: number, now: Date) {
	const before = new Date(now.getTime() - days * 86_400_000);
	return and(
		listed(ownerId),
		sql`${conversation.lastMessageAt} < ${before.toISOString()}::timestamptz`,
		action === 'read'
			? and(isUnread, eq(conversation.markedUnread, false))
			: and(waiting(), sql`not ${flagged}`)
	);
}

export async function tidyCounts(db: Db, ownerId: string, days: number, now = new Date()) {
	const of = async (action: Tidy) =>
		(
			await db
				.select({ n: count() })
				.from(conversation)
				.where(old(ownerId, action, days, now))
		)[0].n;
	return { read: await of('read'), noReply: await of('noReply') };
}

/** Marks every old chat at once, and says how each was before, for Undo. */
export async function tidy(
	db: Db,
	ownerId: string,
	action: Tidy,
	days: number,
	now = new Date()
): Promise<Marks[]> {
	const before = await db
		.select({
			id: conversation.id,
			seenAt: conversation.seenAt,
			markedUnread: conversation.markedUnread,
			noReplyAt: conversation.noReplyAt,
			needsReplyAt: conversation.needsReplyAt
		})
		.from(conversation)
		.where(old(ownerId, action, days, now));
	const newest = sql`${conversation.lastMessageAt}`;
	for (let from = 0; from < before.length; from += 1000) {
		const ids = before.slice(from, from + 1000).map((m) => m.id);
		if (action === 'noReply') await logDecisions(db, ownerId, ids, 'noReply', 'bulk');
		await db
			.update(conversation)
			.set(action === 'read' ? { seenAt: newest } : { noReplyAt: newest })
			.where(and(eq(conversation.ownerId, ownerId), inArray(conversation.id, ids)));
	}
	return before;
}

/**
 * "Never for this sender", and taking it back. `expect` is the "Expect replies" button rather
 * than Undo: it also beats the automated rules, and lets what they last said wait again.
 */
export async function setNoReplies(
	db: Db,
	ownerId: string,
	id: string,
	on: boolean,
	expect = false
) {
	if (on) await logDecisions(db, ownerId, [id], 'never');
	else if (expect) await logDecisions(db, ownerId, [id], 'expect');
	else await undoDecision(db, ownerId, eq(replyDecision.conversationId, id), ['never']);
	await db
		.update(conversation)
		.set({ noReplies: on, ...(expect && !on && { expectReplies: true, noReplyAt: null }) })
		.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, id)));
}

/** When each person was last in a conversation with you. */
export async function lastContact(db: Db, ownerId: string): Promise<Record<string, Date>> {
	const rows = await db
		.select({
			personId: channelIdentity.contactId,
			at: sql<Date>`max(${conversation.lastMessageAt})`.mapWith(conversation.lastMessageAt)
		})
		.from(participant)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId)
			)
		)
		.innerJoin(
			conversation,
			and(
				eq(conversation.ownerId, participant.ownerId),
				eq(conversation.id, participant.conversationId)
			)
		)
		.where(
			and(
				eq(participant.ownerId, ownerId),
				eq(channelIdentity.confirmed, true),
				isNotNull(channelIdentity.contactId),
				isNotNull(conversation.lastMessageAt)
			)
		)
		.groupBy(channelIdentity.contactId);
	return Object.fromEntries(rows.map((r) => [r.personId!, r.at]));
}

type Practice = {
	people?: Person[];
	conversations: Conversation[];
	messages: Message[];
	drafts: Draft[];
};

/** Puts the made-up conversations in the tables, so practice uses the same screens. */
export async function seedPractice(db: Db, ownerId: string, practice: Practice) {
	const [has] = await db
		.select({ id: conversation.id })
		.from(conversation)
		.where(eq(conversation.ownerId, ownerId))
		.limit(1);
	if (has) return;
	for (const c of practice.conversations) {
		// Two first visits at once must not trip over each other.
		const row = {
			ownerId,
			id: c.id,
			accountId: 'practice',
			chatId: c.id,
			channel: c.channel,
			kind: c.kind,
			title: c.title ?? '',
			unreadCount: c.unread ? 1 : 0
		};
		await db.insert(conversation).values(row).onConflictDoNothing();
		for (const personId of c.participantIds) {
			const id = `practice-${c.channel}-${personId}`;
			// Their number or username there, so linking and unlinking work as with real chats.
			const written = practice.people
				?.find((p) => p.id === personId)
				?.identities.find((i) => i.channel === c.channel)?.handle;
			await db
				.insert(channelIdentity)
				.values({
					ownerId,
					id,
					channel: c.channel,
					handle: written ?? personId,
					normalised: written ? e164(written) || written.toLowerCase() : `id:${personId}`,
					name: practice.people?.find((p) => p.id === personId)?.name.given ?? personId,
					contactId: personId,
					confirmed: true,
					// Already written on them, so taking it off unlinks it.
					onContact: !!written
				})
				.onConflictDoNothing();
			await db
				.insert(participant)
				.values({ ownerId, conversationId: c.id, identityId: id })
				.onConflictDoNothing();
		}
		const said = practice.messages.filter((m) => m.conversationId === c.id);
		if (said.length) {
			const rows = said.map((m) => ({
				ownerId,
				conversationId: c.id,
				id: m.id,
				senderId: m.senderId === 'me' ? null : `practice-${c.channel}-${m.senderId}`,
				fromMe: m.senderId === 'me',
				at: m.at,
				text: m.text,
				reaction: isReaction(m),
				reactions: m.reactions ?? [],
				replyToId: m.replyTo?.id ?? null
			}));
			await db.insert(message).values(rows).onConflictDoNothing();
		}
		await summarise(db, ownerId, c.id);
	}
}

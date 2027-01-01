/** Pure helpers for people: combined history, send targets and birthdays. */
import { e164 } from './handles.ts';
import { dayKey, quotedBy } from './rules.ts';
import { displayName, type Birthday, type Labelled } from './contact.ts';
import type { Outgoing } from './inbox.ts';
import type { Channel, ChannelIdentity, Conversation, Message, Person } from './types.ts';

export type TimelineItem =
	/** `on` is the message a reaction was moved under; `at` is then that message's time. */
	| { kind: 'message'; at: Date; message: Message; on?: Message }
	| { kind: 'group'; at: Date; conversation: Conversation };

const byTime = (a: { at: Date }, b: { at: Date }) => a.at.getTime() - b.at.getTime();

const spaced = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The latest earlier message in the same chat that a reaction quotes, if it is loaded. */
function reactedTo(
	reaction: Message,
	earlier: { message: Message; spaced: string }[]
): Message | undefined {
	if (!reaction.reaction || reaction.deleted || !earlier.length) return;
	const quoted = spaced(quotedBy(reaction.text) ?? '');
	if (!quoted) return;
	for (let i = earlier.length - 1; i >= 0; i--) {
		if (earlier[i].spaced === quoted) return earlier[i].message;
	}
	const start = quoted.replace(/(…|\.\.\.)$/, '').trim();
	if (start === quoted || !start) return;
	for (let i = earlier.length - 1; i >= 0; i--) {
		if (earlier[i].spaced.startsWith(start)) return earlier[i].message;
	}
}

/**
 * Each reaction goes straight after the message it quotes, in the order they were made. One
 * whose message cannot be told stays at its own time.
 */
function underSources(items: TimelineItem[]): TimelineItem[] {
	const earlierByChat = new Map<string, { message: Message; spaced: string }[]>();
	const under = new Map<Message, TimelineItem[]>();
	const moved = new Set<TimelineItem>();
	for (const item of items) {
		if (item.kind !== 'message') continue;
		const m = item.message;
		const chatEarlier = earlierByChat.get(m.conversationId);
		if (m.reaction) {
			const on = chatEarlier ? reactedTo(m, chatEarlier) : undefined;
			if (on) {
				const list = under.get(on);
				const entry: TimelineItem = { ...item, at: on.at, on };
				if (list) list.push(entry);
				else under.set(on, [entry]);
				moved.add(item);
			}
		} else {
			const entry = { message: m, spaced: spaced(m.text) };
			if (chatEarlier) chatEarlier.push(entry);
			else earlierByChat.set(m.conversationId, [entry]);
		}
	}
	return items.flatMap((item) => {
		if (moved.has(item)) return [];
		return item.kind === 'message' ? [item, ...(under.get(item.message) ?? [])] : [item];
	});
}

/**
 * What the timeline shows. The combined view stands each of a person's groups in with a single
 * marker, placed when someone else last wrote there (or, if only you have, at the last
 * message). While older messages are still to be loaded, a marker from before them waits.
 */
export function timeline(
	messages: Message[],
	groups: Conversation[],
	older = false
): TimelineItem[] {
	const items = messages.map((message): TimelineItem => ({
		kind: 'message',
		at: message.at,
		message
	}));
	const from = older ? messages[0]?.at : undefined;
	const markers = groups.flatMap((conversation): TimelineItem[] => {
		const at = conversation.theirAt ?? conversation.lastAt;
		return at && !(from && at < from) ? [{ kind: 'group', at, conversation }] : [];
	});
	return underSources([...items, ...markers].sort(byTime));
}

/** Adds what the server sent to what is on screen, newer copies winning. */
export function mergeMessages(had: Message[], got: Message[]): Message[] {
	const key = (m: Message) => `${m.conversationId}\n${m.id}`;
	const all = new Map([...had, ...got].map((m) => [key(m), m]));
	return [...all.values()].sort((a, b) => byTime(a, b) || a.id.localeCompare(b.id));
}

/** Maximum messages kept mounted when a chat is pinned near the newest message. */
export const LIVE_MESSAGE_LIMIT = 150;

/**
 * Caps an open thread's retained messages so a chat left open for days does not accumulate
 * thousands of DOM nodes and decoded attachments. Trimming sets `older: true` so the user
 * can still scroll up to reload earlier history on demand.
 */
export function trimMessageWindow(
	messages: Message[],
	older: boolean,
	max = LIVE_MESSAGE_LIMIT
): { messages: Message[]; older: boolean } {
	if (messages.length <= max) return { messages, older };
	return { messages: messages.slice(-max), older: true };
}

/** How far apart the send and its stored copy can be, either side. */
const BEFORE = 60_000;
const AFTER = 2 * 60_000;

/**
 * What you sent from here that still needs drawing as its own bubble: not yet stored, or not yet
 * confirmed. One that is stored, or older than the part of the chat on screen, is history, which
 * shows in its place once that part is loaded.
 *
 * A stored copy can arrive before Beeper has said which message the send became. One still
 * "sending" is then matched to your stored message with the same words at the same moment, each
 * stored message standing for one send only. A failed or unknown one is never hidden this way.
 */
export function unseenSends(outgoing: Outgoing[], shown: Message[]): Outgoing[] {
	const key = (conversationId: string, id: string) => `${conversationId}\n${id}`;
	const stored = new Set(shown.map((m) => key(m.conversationId, m.id)));
	const first = shown[0]?.at;
	const claimed = new Set(
		outgoing.flatMap((o) => (o.messageId ? [key(o.conversationId, o.messageId)] : []))
	);
	const copyOf = (o: Outgoing) =>
		shown.find(
			(m) =>
				m.senderId === 'me' &&
				m.conversationId === o.conversationId &&
				!claimed.has(key(m.conversationId, m.id)) &&
				m.text.trim() === o.text.trim() &&
				!!m.attachments?.length === !!o.file &&
				m.at.getTime() >= o.at.getTime() - BEFORE &&
				m.at.getTime() <= o.at.getTime() + AFTER
		);
	return outgoing.filter((o) => {
		if (o.messageId) {
			return !(stored.has(key(o.conversationId, o.messageId)) || (first && o.at < first));
		}
		if (o.state !== 'sending') return true;
		const copy = copyOf(o);
		if (copy) claimed.add(key(copy.conversationId, copy.id));
		return !copy;
	});
}

export function conversationLabel(c: Conversation): string {
	return c.kind === 'group' ? `${c.title} (group) · ${c.channel}` : c.channel;
}

/**
 * Where a reply goes when the person has not picked: their most recently used direct
 * conversation. A group is never chosen for you.
 */
export function defaultTarget(conversations: Conversation[]): Conversation | undefined {
	const direct = conversations.filter((c) => c.kind === 'direct');
	const used = (c: Conversation) => c.lastAt?.getTime() ?? 0;
	return direct.sort((a, b) => used(b) - used(a))[0];
}

export type ChannelChoice = {
	channel: Channel;
	/** All their one-to-one chats there; more than one when they have several numbers. */
	chats: Conversation[];
	/** The one the channel's button picks. */
	main: Conversation;
};

/**
 * One choice per channel, so several numbers do not mean several buttons. The main chat is the
 * number you chose, else the one marked preferred, else the one Google calls primary, else the
 * one used most recently.
 */
export function channelChoices(
	direct: Conversation[],
	who?: { mainNumber?: string; phones: Labelled[]; identities?: ChannelIdentity[] }
): ChannelChoice[] {
	const preferred = who?.identities?.find((i) => i.preferred);
	const primary = who?.phones.find((p) => p.primary);
	const wanted = [who?.mainNumber, preferred?.handle, primary?.e164 || primary?.value].flatMap(
		(number) => (number && e164(number)) || []
	);
	return [...new Set(direct.map((c) => c.channel))].map((channel) => {
		const chats = direct.filter((c) => c.channel === channel);
		const chosen = wanted
			.map((number) => chats.find((c) => e164(c.handle ?? '') === number))
			.find(Boolean);
		return { channel, chats, main: chosen ?? defaultTarget(chats)! };
	});
}

/**
 * Takes a number as the person's main one: replies default to it, its channel entry is the
 * preferred one, and a matching contact number becomes primary (sync then tells Google).
 */
export function chooseMainNumber(who: Person, number: string, channel?: Channel) {
	const wanted = e164(number);
	if (!wanted) return;
	who.mainNumber = number;
	const is = (value: string) => e164(value) === wanted;
	if (who.phones.some((p) => is(p.e164 || p.value))) {
		for (const p of who.phones) p.primary = is(p.e164 || p.value);
	}
	const identity =
		who.identities.find((i) => i.channel === channel && is(i.handle)) ??
		who.identities.find((i) => i.preferred && is(i.handle)) ??
		who.identities.find((i) => is(i.handle));
	if (identity) for (const i of who.identities) i.preferred = i === identity;
}

const DAY = 86_400_000;
const UTC_MONTH_DAY = new Intl.DateTimeFormat('en-US', {
	month: 'long',
	day: 'numeric',
	timeZone: 'UTC'
});

export function nextBirthday(birthday: Birthday, now: Date) {
	const [year, month, day] = dayKey(now).split('-').map(Number);
	const today = Date.UTC(year, month - 1, day);
	// A February 29 birthday lands on March 1 in other years.
	let at = Date.UTC(year, birthday.month - 1, birthday.day);
	if (at < today) at = Date.UTC(year + 1, birthday.month - 1, birthday.day);
	return {
		inDays: Math.round((at - today) / DAY),
		turns: birthday.year ? new Date(at).getUTCFullYear() - birthday.year : undefined
	};
}

export function birthdayText(birthday: Birthday, now: Date): string {
	const date = UTC_MONTH_DAY.format(new Date(Date.UTC(2000, birthday.month - 1, birthday.day)));
	return `${date}, ${birthdayCountdown(birthday, now)}`;
}

/** How long until it, and the age it brings where the year is known. */
export function birthdayCountdown(birthday: Birthday, now: Date): string {
	const { inDays, turns } = nextBirthday(birthday, now);
	const when = inDays === 0 ? 'today' : inDays === 1 ? 'tomorrow' : `in ${inDays} days`;
	return `${when}${turns ? `, turning ${turns}` : ''}`;
}

/** A birthday as typed: month 0 and an empty day mean not chosen. */
export type BirthdayParts = { month: number; day: number | null; year: number | null };

/** The birthday typed, nothing when both month and day are empty, or null while it is not one. */
export function readBirthday({ month, day, year }: BirthdayParts): Birthday | undefined | null {
	if (!month && !day) return undefined;
	if (!month || !day || !Number.isInteger(day) || !isRealDate(month, day)) return null;
	if (year && !(Number.isInteger(year) && year >= 1900 && year <= 2100)) return null;
	return { month, day, ...(year && { year }) };
}

export const birthdayParts = (birthday: Birthday | undefined): BirthdayParts => ({
	month: birthday?.month ?? 0,
	day: birthday?.day ?? null,
	year: birthday?.year ?? null
});

/** Why what was typed is not a birthday, if it is not. */
export function birthdayProblem(parts: BirthdayParts): string | undefined {
	if (readBirthday(parts) !== null) return;
	const { month, day, year } = parts;
	if (!month || !day) return 'Choose both a month and a day.';
	if (year && (year < 1900 || year > 2100)) return 'Use a four-digit year, or leave it empty.';
	return 'Pick a real month and day.';
}

/** True when the month and day exist (February 29 counts). */
export function isRealDate(month: number, day: number): boolean {
	const date = new Date(Date.UTC(2000, month - 1, day));
	return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Contacts to offer when linking a sender by hand. With nothing typed, those sharing a part of
 * the name the network uses. Only ever offered: you choose.
 */
export function findContacts(people: Person[], query: string, senderName = ''): Person[] {
	const typed = query.trim().toLowerCase();
	const words = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u);
	const theirs = new Set(words(senderName).filter((w) => w.length > 2));
	const matches = (p: Person) => {
		const name = [displayName(p), p.name.given, p.name.family, p.nickname].filter(Boolean);
		if (!typed) return words(name.join(' ')).some((w) => theirs.has(w));
		return [
			...name,
			...p.phones.map((n) => n.value),
			...p.emails.map((e) => e.value),
			...p.identities.map((i) => i.handle)
		].some((value) => value!.toLowerCase().includes(typed));
	};
	return people
		.filter((p) => !p.archivedAt && matches(p))
		.sort((a, b) => displayName(a).localeCompare(displayName(b)))
		.slice(0, 8);
}

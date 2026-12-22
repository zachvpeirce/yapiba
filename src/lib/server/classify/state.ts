/**
 * What a reply classifier is told, and what it answers. Pure: no database, no network. The test
 * set and the app both build the input here, so the two cannot drift. Anything later than the
 * moment of the decision is thrown away here, and private details are removed here.
 * See docs/CLASSIFIER_DATASET.md.
 */
import { displayName } from '../../contact.ts';
import { timeZone } from '../../general.ts';
import { kindOf } from '../../files.ts';
import { callTaken, dayKey, isReaction } from '../../rules.ts';
import type { Attachment, Channel, Person, Tier } from '../../types.ts';
import { privateStrings, redact } from './redact.ts';

/** What a classifier answers. All are probabilities. */
export type Decision = {
	needsReply: number;
	/** v4 only: something they asked earlier is still open, whatever the last message says. */
	openAsk?: number;
	/** How soon, if it does. These three add up to 1. */
	priority: { now: number; day: number; week: number };
};

export type ChatMessage = {
	at: Date;
	fromMe: boolean;
	text: string;
	reaction?: boolean;
	attachments?: Pick<Attachment, 'type' | 'mimeType' | 'voice' | 'sticker' | 'gif'>[];
};

/** One one-to-one chat, as stored. Never a group. */
export type Chat = {
	channel: Channel;
	/** Every stored message, in any order. History figures are worked out from these. */
	messages: ChatMessage[];
	/** When you wrote to, or took a call with, the same contact on another one-to-one chat. */
	elsewhere?: Date[];
	/** Left out for a sender who is not a saved contact. */
	contact?: Person;
};

export type ModelState = {
	message: {
		channel: Channel;
		date: string;
		weekday: string;
		time: string;
		/** Their messages since you last replied, oldest first. */
		texts: string[];
		attachments: string[];
	};
	before: { from: 'me' | 'them'; secondsBefore: number; text: string; attachments: string[] }[];
	history: {
		everReplied: boolean;
		earlierBursts: number;
		/** Share of those you had answered by now, 0 to 1. Null when there are none. */
		answeredShare: number | null;
		typicalReplySeconds: number | null;
		daysSinceIWrote: number | null;
		/** How far back the stored history goes. It is often cut short. */
		daysStored: number;
	};
	contact: {
		name: string;
		tier: Tier;
		labels: string[];
		jobTitle: string;
		organisation: string;
		about: string;
		googleNote: string;
		notes: { date: string; text: string }[];
	} | null;
};

/** A silence longer than this starts a new burst. */
export const BURST_GAP = 6 * 3_600_000;
const BEFORE = 2;
const TEXTS = 20;
const TEXT = 2000;
const NOTES = 5;

/** A line a network leaves for a call, whether or not it connected. */
const CALL_LINE =
	/^((missed|incoming|outgoing|declined) )?((voice|video|audio) )?call( [•·].*)?$|^missed (voice |video |audio )?call$/i;

export const isCall = (text: string) => CALL_LINE.test(text.trim()) || callTaken(text.trim());

/** Something that counts as you answering: your message, or a call that connected. */
export const answers = (m: ChatMessage) => !isReaction(m) && (m.fromMe || callTaken(m.text.trim()));

export type Burst = {
	/** Their messages, oldest first, without reactions. Empty for a burst that is one. */
	messages: ChatMessage[];
	/** 'message' has something to answer. The other two never wait for a reply. */
	kind: 'message' | 'call' | 'reaction';
	startAt: Date;
	/** When the decision is made: their newest message in it. */
	at: Date;
	/** The first time you answered afterwards, here or elsewhere. */
	repliedAt?: Date;
};

const byTime = <T extends { at: Date }>(list: T[]) => [...list].sort((a, b) => +a.at - +b.at);

/** Their messages with no answer from you between them, split by long silences. */
export function bursts(messages: ChatMessage[], elsewhere: Date[] = []): Burst[] {
	const events: { at: Date; message?: ChatMessage }[] = byTime([
		...messages.map((message) => ({ at: message.at, message })),
		...elsewhere.map((at) => ({ at }))
	]);
	const done: Burst[] = [];
	/** Those you have not answered yet. */
	let waiting: Burst[] = [];
	let open: Burst | undefined;
	for (const { at, message } of events) {
		if (!message || answers(message)) {
			for (const burst of waiting) if (at > burst.at) burst.repliedAt = at;
			waiting = waiting.filter((b) => !b.repliedAt);
			open = undefined;
			continue;
		}
		if (message.fromMe) continue; // Your reaction is not a reply.
		if (!open || +at - +open.at > BURST_GAP) {
			open = { messages: [], kind: 'reaction', startAt: at, at };
			done.push(open);
			waiting.push(open);
		}
		if (isReaction(message)) continue;
		const call = isCall(message.text);
		if (open.kind !== 'message') open.kind = call ? 'call' : 'message';
		open.messages.push(message);
		open.at = at;
	}
	return done;
}

const attachmentTypes = (m: ChatMessage) =>
	(m.attachments ?? []).map((a) =>
		a.sticker ? 'sticker' : a.voice ? 'voice message' : a.gif ? 'gif' : kindOf(a)
	);

function median(values: number[]) {
	const sorted = [...values].sort((a, b) => a - b);
	const half = sorted.length >> 1;
	return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const DAY = 86_400_000;

function contactOf(person: Person, at: Date, clean: (text: string) => string) {
	const [org] = person.organizations;
	return {
		name: clean(displayName(person)),
		tier: person.tier,
		labels: person.labels.map(clean),
		jobTitle: clean(org?.title ?? ''),
		organisation: clean(org?.name ?? ''),
		about: clean(person.about).slice(0, TEXT),
		googleNote: clean(person.googleNote ?? '').slice(0, TEXT),
		notes: byTime(person.notes.filter((n) => n.at < at))
			.slice(-NOTES)
			.map((n) => ({ date: dayKey(n.at), text: clean(n.text).slice(0, TEXT) }))
	};
}

/**
 * The input for deciding about their newest unanswered messages, as of `at`. Nothing after `at`
 * is looked at. Undefined when there is nothing to decide: you have answered, or there is only
 * a call or a reaction.
 */
export function modelState(chat: Chat, at: Date): ModelState | undefined {
	const messages = byTime(chat.messages.filter((m) => m.at <= at));
	const elsewhere = (chat.elsewhere ?? []).filter((t) => t <= at);
	const all = bursts(messages, elsewhere);
	const current = all.findLast((b) => b.kind === 'message');
	if (!current || current.repliedAt) return undefined;

	const known = chat.contact ? privateStrings(chat.contact) : [];
	const clean = (text: string) => redact(text, known);
	const said = (m: ChatMessage) => clean(m.text).slice(0, TEXT);

	const mine = [...messages.filter(answers).map((m) => m.at), ...elsewhere];
	const lastMine = mine.length ? Math.max(...mine.map(Number)) : undefined;
	const earlier = all.filter((b) => b.kind === 'message' && b.at < current.startAt);
	const answered = earlier.filter((b) => b.repliedAt);
	const moment = current.at;

	return {
		message: {
			channel: chat.channel,
			date: dayKey(moment),
			weekday: moment.toLocaleDateString('en-US', { weekday: 'long', timeZone: timeZone() }),
			time: moment.toLocaleTimeString('en-GB', {
				hour: '2-digit',
				minute: '2-digit',
				timeZone: timeZone()
			}),
			texts: current.messages.slice(-TEXTS).map(said),
			attachments: [...new Set(current.messages.flatMap(attachmentTypes))]
		},
		before: messages
			.filter((m) => !isReaction(m) && m.at < current.startAt)
			.slice(-BEFORE)
			.map((m) => ({
				from: m.fromMe ? ('me' as const) : ('them' as const),
				secondsBefore: Math.round((+current.startAt - +m.at) / 1000),
				text: said(m),
				attachments: attachmentTypes(m)
			})),
		history: {
			everReplied: messages.some(answers),
			earlierBursts: earlier.length,
			answeredShare: earlier.length ? round(answered.length / earlier.length, 2) : null,
			typicalReplySeconds: answered.length
				? Math.round(median(answered.map((b) => (+b.repliedAt! - +b.at) / 1000)))
				: null,
			daysSinceIWrote: lastMine === undefined ? null : round((+moment - lastMine) / DAY, 1),
			daysStored: messages.length ? Math.floor((+moment - +messages[0].at) / DAY) : 0
		},
		contact: chat.contact ? contactOf(chat.contact, moment, clean) : null
	};
}

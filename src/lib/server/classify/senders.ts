/**
 * Looking for rules that spot a sender who never needs a reply, against the ones the user marked
 * that way. Pure. The user allowed (2026-12-08) one thing to be read: the newest message of a
 * marked chat, once it is more than 48 hours old, and later the sender's contact details for
 * those chats. `readable` is the only way either comes out.
 * It is better to let one of these through than to hide a real message.
 */
import { CODE, NO_REPLY, OPT_OUT, SERVICE, shortCode, SYSTEM } from './automated.ts';
import { AUTOMATED, type Source } from './dataset.ts';
import { redact } from './redact.ts';
import { plain } from './review.ts';
import { answers } from './state.ts';

const HOUR = 3_600_000;
export const OLD_ENOUGH = 48 * HOUR;
/** The user looked through chats this recent, so an unmarked one is probably wanted. */
export const REVIEWED = 90 * 24 * HOUR;

export const isMarked = (chat: Source) => chat.noReplies || !!chat.contact?.noReplies;

const newest = (chat: Source) =>
	chat.messages.reduce((a, b) => (b.at > a.at ? b : a), chat.messages[0]);

/** What kind of address they write from. */
export function senderShape(sender: string) {
	if (shortCode(sender)) return 'short code';
	const digits = sender.replace(/\D/g, '');
	if (/^\+?[\d\s().-]+$/.test(sender) && digits) {
		return /^1?8(00|33|44|55|66|77|88)\d{7}$/.test(digits) ? 'toll-free' : 'phone number';
	}
	if (/^\S+@\S+\.\S+$/.test(sender)) return 'email';
	return 'name';
}

const LINK = /\bhttps?:\/\/|\bwww\.|\b[a-z0-9-]+\.(com|net|org|co|io|ly|us|gov|link|me)\/\S*/i;
const NOTICE =
	/\b(your (order|package|delivery|appointment|reservation|payment|account|statement|prescription|ride|table)|has (shipped|been delivered)|out for delivery|% off|\$\d+ off|promo code|limited time|sale ends|donate|vote)\b/i;

export type Features = {
	saved: boolean;
	shape: ReturnType<typeof senderShape>;
	/** You have written, or taken a call, here or with this contact elsewhere. */
	iWrote: boolean;
	theirs: number;
	optOut: boolean;
	code: boolean;
	noReply: boolean;
	automated: boolean;
	link: boolean;
	notice: boolean;
	service: boolean;
	/** Nothing from them but lines an app wrote. */
	systemOnly: boolean;
};

export function features(chat: Source): Features {
	const theirs = chat.messages.filter((m) => !m.fromMe);
	const said = (pattern: RegExp) => theirs.some((m) => pattern.test(m.text));
	return {
		saved: !!chat.contact,
		shape: senderShape(chat.sender),
		iWrote: chat.messages.some(answers) || !!chat.elsewhere?.length,
		theirs: theirs.length,
		optOut: said(OPT_OUT),
		code: said(CODE),
		noReply: said(NO_REPLY),
		automated: said(AUTOMATED),
		link: said(LINK),
		notice: said(NOTICE),
		service: said(SERVICE),
		systemOnly: theirs.length > 0 && theirs.every((m) => SYSTEM.test(m.text.trim()))
	};
}

/** None applies to a saved contact or a chat you have written in: those are never hidden. */
const stranger = (f: Features) => !f.saved && !f.iWrote;

export const RULES: [string, (f: Features) => boolean][] = [
	['short code', (f) => f.shape === 'short code'],
	['toll-free number', (f) => f.shape === 'toll-free'],
	['says how to opt out', (f) => f.optOut],
	['sends a code', (f) => f.code],
	['says not to reply', (f) => f.noReply],
	['a link and notice wording', (f) => f.link && f.notice],
	['a link, nothing else known', (f) => f.link],
	['notice wording', (f) => f.notice],
	['service wording', (f) => f.service],
	['only app lines', (f) => f.systemOnly]
];

/** The rules offered as safe enough to use together. */
export const CHOSEN = [
	'short code',
	'says how to opt out',
	'sends a code',
	'says not to reply',
	'service wording',
	'only app lines'
] as const;

export const hits = (chat: Source, name: string) => {
	const f = features(chat);
	return stranger(f) && !!RULES.find(([n]) => n === name)?.[1](f);
};

export type Group = 'marked' | 'unmarked, recent' | 'unmarked, older';

export function groupOf(chat: Source, now: Date): Group {
	if (isMarked(chat)) return 'marked';
	return +now - +newest(chat).at <= REVIEWED ? 'unmarked, recent' : 'unmarked, older';
}

/** Chats with something from them. */
export const judged = (chats: Source[]) => chats.filter((c) => c.messages.some((m) => !m.fromMe));

/** The newest message of each marked chat that is old enough: all that may be read. */
export function readable(chats: Source[], now: Date) {
	return judged(chats)
		.filter(isMarked)
		.flatMap((chat) => {
			const last = newest(chat);
			if (+now - +last.at <= OLD_ENOUGH) return [];
			const f = features(chat);
			return {
				id: chat.id,
				sender: plain(chat.sender).slice(0, 80),
				from: last.fromMe ? 'me' : 'them',
				shape: f.shape,
				saved: f.saved,
				iWrote: f.iWrote,
				theirs: f.theirs,
				rules: RULES.filter(([name]) => hits(chat, name)).map(([name]) => name),
				text: plain(redact(last.text)).replace(/\s+/g, ' ').slice(0, 300)
			};
		});
}

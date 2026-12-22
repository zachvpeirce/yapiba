/**
 * Takes private details out of text before it goes into a model's input. Works on patterns, so
 * it can miss an unusual one; where unsure it removes. Names are left in. See
 * docs/CLASSIFIER_DATASET.md.
 */
import type { Person } from '../../types.ts';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const LINK =
	/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"]+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|us|me|ly|gg|gl|be|app|dev|edu|gov|info|biz|ai|cc|tv|link|page|xyz)\b(?:\/[^\s<>"]*)?/gi;
/** Beeper's own account, chat and message ids, and other long machine ids. */
const MACHINE_ID =
	/[!@$][\w.=/+-]+:[\w-]+(?:\.[\w-]+)+|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HANDLE = /(?<![\w@])@[a-z0-9_][a-z0-9_.]{1,}/gi;

const UNIT = String.raw`(?:,?\s*(?:apt|apartment|unit|suite|ste|#)\.?\s*#?[\w-]+)?`;
const PLACE = String.raw`(?:,\s*[A-Za-z .'-]{2,30},?\s*[A-Z]{2}(?:\s+\d{5}(?:-\d{4})?)?)?`;
const NOT_A_STREET = String.raw`(?!(?:of|on|in|to|the|a|an|and|or|for|min|mins|minutes|hours|days|more|of us)\b)`;
const WORDS = String.raw`(?:${NOT_A_STREET}[\w'.]+\s+){1,3}?`;
/** Endings that mean a street however they are written. */
const SURE = 'street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|highway|hwy|parkway|pkwy';
/** Endings that are also ordinary words, so they count only with a capital. */
const MAYBE = 'Way|Drive|Dr|Court|Ct|Circle|Cir|Place|Pl|Terrace|Trail|Trl|Loop';
const anyCase = (list: string) =>
	list.replace(/[a-z]/gi, (c) => `[${c.toLowerCase()}${c.toUpperCase()}]`);
const ADDRESSES = [
	new RegExp(String.raw`\b\d{1,6}\s+${WORDS}(?:${anyCase(SURE)})\b\.?${UNIT}${PLACE}`, 'g'),
	new RegExp(String.raw`\b\d{1,6}\s+${WORDS}(?:${MAYBE})\b\.?${UNIT}${PLACE}`, 'g'),
	// Grid addresses: 1200 S 450 W.
	/\b\d{1,5}\s+(?:[NSEW]|North|South|East|West)\.?\s+\d{1,5}\s+(?:[NSEW]|North|South|East|West)\b\.?/gi,
	/\bP\.?\s?O\.?\s?Box\s+\d+/gi,
	// A state and ZIP code on their own.
	/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/g
];

/** Digits with the punctuation phone and card numbers are written with. */
const DIGITS = /(?<![\w$])\+?\(?\d[\d (). ‐-―-]{4,}\d(?!\w)/g;
const DATE = /^\d{4}-\d\d-\d\d$/;
const LONG_RUN = /\d{6,}/g;

/** `known` are exact strings to remove wherever they appear. */
export function redact(text: string, known: string[] = []): string {
	let out = text;
	for (const secret of [...known].sort((a, b) => b.length - a.length)) {
		out = out.replace(new RegExp(escape(secret), 'gi'), '[private]');
	}
	out = out.replace(MACHINE_ID, '[id]').replace(EMAIL, '[email]').replace(LINK, '[link]');
	for (const address of ADDRESSES) out = out.replace(address, '[address]');
	return out
		.replace(HANDLE, '[handle]')
		.replace(DIGITS, (found) => {
			const count = found.replace(/\D/g, '').length;
			if (count < 7 || DATE.test(found)) return found;
			return count > 15 ? '[number]' : '[phone]';
		})
		.replace(LONG_RUN, '[number]');
}

/** What is written on a contact that must not turn up in their text or notes either. */
export function privateStrings(person: Person): string[] {
	const found = [
		...person.phones.flatMap((p) => [p.value, p.e164 ?? '']),
		...person.emails.map((e) => e.value),
		...person.urls.map((u) => u.value),
		...person.addresses.flatMap((a) => a.formatted.split('\n')[0]),
		// A handle that is only their name is a name, and names are allowed.
		...person.identities.map((i) => i.handle).filter((h) => !/\s/.test(h) && /[\d_.@]/.test(h))
	];
	return [...new Set(found.map((s) => s.trim()).filter((s) => s.length >= 4))];
}

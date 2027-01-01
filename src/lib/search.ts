/**
 * What was typed, as words to look for: each on its own and in any order, so "theo & nad" finds
 * "Nadia, Theo & Theo". The matching itself is done by Postgres (`server/search.ts`).
 */

const AROUND = /^["'“”‘’([{.!?:;-]+|["'“”‘’)\]}.!?:;-]+$/g;

/** A run that reads like a phone number, not part of a word or an address. */
const WRITTEN_NUMBER = /(?<![\p{L}\p{N}@])\+?\(?\d[\d ().-]*\d(?![\p{L}\p{N}@])/gu;

/**
 * The digits of a typed number, without what may be left off when it is written: North
 * America's leading 1, or the 0 that other places drop after a country code.
 */
function asDigits(written: string): string {
	const digits = written.replace(/\D/g, '');
	// Two years side by side are two words.
	if (digits.length < 7 || /^(19|20)\d\d( (19|20)\d\d)+$/.test(written)) return written;
	if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
	return digits.length >= 9 && digits.startsWith('0') ? digits.slice(1) : digits;
}

/** The words to look for, lowercased. Empty only when nothing was typed. */
export function searchTerms(query: string): string[] {
	const typed = query.trim().toLowerCase();
	const words = typed
		.replace(WRITTEN_NUMBER, asDigits)
		.split(/[\s,&+]+/)
		.map((word) => word.replace(AROUND, ''))
		.filter(Boolean);
	const named = words.filter((word) => word !== 'and');
	const terms = [...new Set(named.length ? named : words)].slice(0, 8);
	// Nothing but punctuation: look for it as typed.
	return terms.length || !typed ? terms : [typed];
}

/**
 * Whether a term is of a script written with spaces, so it must begin a word: "ann" does not
 * find "planning". Numbers and addresses are found anywhere, as are Chinese and the like.
 */
export const startsWord = (term: string): boolean =>
	/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(term) && !/[\d@]/.test(term);

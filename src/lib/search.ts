/**
 * How typed words are matched: each on its own and in any order, so "theo & nad" finds
 * "Nadia, Theo & Theo". Used by the Messages search (`server/messages.ts`) and ⌘K.
 */

const AROUND = /^["'“”‘’([{.!?:;-]+|["'“”‘’)\]}.!?:;-]+$/g;

/** The words to look for, lowercased. Empty only when nothing was typed. */
export function searchTerms(query: string): string[] {
	const typed = query.trim().toLowerCase();
	const words = typed
		.split(/[\s,&+]+/)
		.map((word) => word.replace(AROUND, ''))
		.filter(Boolean);
	const named = words.filter((word) => word !== 'and');
	const terms = [...new Set(named.length ? named : words)].slice(0, 8);
	// Nothing but punctuation: look for it as typed.
	return terms.length || !typed ? terms : [typed];
}

/**
 * Whether a term must begin a word, so "ann" does not find "planning". Numbers and addresses
 * are found anywhere, as are scripts written without spaces.
 */
export const startsWord = (term: string): boolean =>
	/^[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(term) && !/[\d@]/.test(term);

const escaped = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Patterns for `RegExp` and Postgres `~*` alike, once `letters` says what a word is made of. */
export const wordPattern = (term: string, letters: string, whole = false): string =>
	(startsWord(term) ? `(^|[^${letters}])` : '') +
	escaped(term) +
	(whole && startsWord(term) ? `($|[^${letters}])` : '');

/** A typed word, and the spellings it may stand for in a name. */
export type Term = { typed: string; names: string[] };

/** Short words are too easily one letter from each other. */
const LONG = 4;

/** One letter wrong, missing, extra, or swapped with its neighbour. */
export function oneTypo(a: string, b: string): boolean {
	if (a === b || Math.abs(a.length - b.length) > 1) return false;
	let i = 0;
	while (a[i] === b[i]) i++;
	const rest = (x: number, y: number) => a.slice(i + x) === b.slice(i + y);
	if (a.length !== b.length) return a.length > b.length ? rest(1, 0) : rest(0, 1);
	return rest(1, 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && rest(2, 2));
}

/** The words of some names, for `widen`. Addresses are left out: "email" is not "gmail". */
export const nameWords = (names: string[]): Set<string> =>
	new Set(
		names
			.flatMap((name) => name.toLowerCase().split(/\s+/))
			.filter((part) => !part.includes('@'))
			.flatMap((part) => part.split(/[^\p{L}]+/u))
			.filter(Boolean)
	);

export const mayBeTypo = (term: string): boolean =>
	term.length >= LONG && /^\p{L}+$/u.test(term) && startsWord(term);

/** A word that begins no name may be a slip for one that is spelt nearly the same. */
export function widen(terms: string[], words: Set<string>): Term[] {
	const all = [...words];
	return terms.map((typed) => {
		if (!mayBeTypo(typed) || all.some((word) => word.startsWith(typed)))
			return { typed, names: [typed] };
		const close = all.filter((word) => word.length >= LONG && oneTypo(typed, word));
		return { typed, names: [typed, ...close.slice(0, 5)] };
	});
}

/** 0 when every term is a whole word of the name, 1 when each begins one, else undefined. */
export function nameRank(name: string, terms: Term[]): 0 | 1 | undefined {
	const has = (whole: boolean) =>
		terms.every((term) =>
			// A near spelling must be the whole word.
			term.names.some((spelt) =>
				new RegExp(wordPattern(spelt, '\\p{L}\\p{N}', whole || spelt !== term.typed), 'iu').test(
					name
				)
			)
		);
	if (has(true)) return 0;
	return has(false) ? 1 : undefined;
}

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

/** 0 when every term is a whole word of the name, 1 when each begins one, else undefined. */
export function nameRank(name: string, terms: string[]): 0 | 1 | undefined {
	const has = (whole: boolean) =>
		terms.every((term) => new RegExp(wordPattern(term, '\\p{L}\\p{N}', whole), 'iu').test(name));
	if (has(true)) return 0;
	return has(false) ? 1 : undefined;
}

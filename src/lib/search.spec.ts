import { describe, expect, it } from 'vitest';
import { nameRank, searchTerms, startsWord } from './search.ts';

describe('search words', () => {
	it('takes each word on its own, without joiners or repeats', () => {
		expect(searchTerms(' Theo & nad ')).toEqual(['theo', 'nad']);
		expect(searchTerms('Theo theo, nad')).toEqual(['theo', 'nad']);
		expect(searchTerms('Nadia and Theo')).toEqual(['nadia', 'theo']);
		expect(searchTerms('and')).toEqual(['and']);
		expect(searchTerms(':)')).toEqual([':)']);
		expect(searchTerms('  ')).toEqual([]);
	});

	it('asks for the start of a word, except for numbers, addresses and unspaced scripts', () => {
		expect(['ann', 'éric'].map(startsWord)).toEqual([true, true]);
		expect(['0400', 'a@b.com', '花子'].map(startsWord)).toEqual([false, false, false]);
	});

	it('ranks whole names before beginnings of names', () => {
		expect(nameRank('Michael Chen', ['michael'])).toBe(0);
		expect(nameRank('Michaela Chen', ['michael'])).toBe(1);
		expect(nameRank('Joanne Chen', ['ann'])).toBeUndefined();
		expect(nameRank('Éric Ruiz', ['éric'])).toBe(0);
		expect(nameRank('Michael Chen', ['michael', 'ruiz'])).toBeUndefined();
	});
});

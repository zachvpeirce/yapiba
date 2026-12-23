import { describe, expect, it } from 'vitest';
import { nameRank, nameWords, oneTypo, searchTerms, startsWord, widen } from './search.ts';

const rank = (name: string, ...typed: string[]) =>
	nameRank(
		name,
		typed.map((word) => ({ typed: word, names: [word] }))
	);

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
		expect(rank('Michael Chen', 'michael')).toBe(0);
		expect(rank('Michaela Chen', 'michael')).toBe(1);
		expect(rank('Joanne Chen', 'ann')).toBeUndefined();
		expect(rank('Éric Ruiz', 'éric')).toBe(0);
		expect(rank('Michael Chen', 'michael', 'ruiz')).toBeUndefined();
	});

	it('forgives one slip in a word of four letters or more', () => {
		for (const slip of ['micheal', 'michal', 'michaell', 'nichael'])
			expect(oneTypo(slip, 'michael'), slip).toBe(true);
		expect(oneTypo('michael', 'michael')).toBe(false);
		expect(oneTypo('mchal', 'michael')).toBe(false);
	});

	it('only guesses at a word that begins no name, and never from addresses', () => {
		const words = nameWords(['Michael Chen', 'Michel Roy', 'pat@gmail.com', 'Jon Li']);
		const names = (word: string) => widen([word], words)[0].names;
		expect(names('micheal')).toEqual(['micheal', 'michael', 'michel']);
		expect(nameRank('Michaela Diaz', widen(['micheal'], words))).toBeUndefined();
		expect(names('michael')).toEqual(['michael']);
		expect(names('mich')).toEqual(['mich']);
		expect(names('email')).toEqual(['email']);
		expect(names('joan')).toEqual(['joan']);
	});
});

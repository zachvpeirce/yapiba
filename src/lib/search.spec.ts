import { describe, expect, it } from 'vitest';
import { searchTerms, startsWord } from './search.ts';

describe('search words', () => {
	it('takes each word on its own, without joiners or repeats', () => {
		expect(searchTerms(' Theo & nad ')).toEqual(['theo', 'nad']);
		expect(searchTerms('Theo theo, nad')).toEqual(['theo', 'nad']);
		expect(searchTerms('Nadia and Theo')).toEqual(['nadia', 'theo']);
		expect(searchTerms('and')).toEqual(['and']);
		expect(searchTerms(':)')).toEqual([':)']);
		expect(searchTerms('  ')).toEqual([]);
	});

	it('reads a phone number as its digits, however it is typed', () => {
		for (const typed of ['(202) 555-0186', '202.555.0186', '+1 202 555 0186', '+12025550186'])
			expect(searchTerms(typed), typed).toEqual(['2025550186']);
		// The 0 dropped after a country code.
		expect(searchTerms('0412 345 678')).toEqual(['412345678']);
		expect(searchTerms('pat 555-0186')).toEqual(['pat', '5550186']);
		expect(searchTerms('0186')).toEqual(['0186']);
		expect(searchTerms('2025 2026')).toEqual(['2025', '2026']);
		expect(searchTerms('pat2025550186@example.com')).toEqual(['pat2025550186@example.com']);
	});

	it('asks for the start of a word, except for numbers, addresses and unspaced scripts', () => {
		expect(['ann', 'éric'].map(startsWord)).toEqual([true, true]);
		expect(['0400', 'a@b.com', '花子'].map(startsWord)).toEqual([false, false, false]);
	});
});

import { describe, expect, it } from 'vitest';
import { callingCode, DIALLING_COUNTRIES, internationalNumber } from './dialling.ts';
import { isCountry } from './general.ts';

describe('phone country', () => {
	it('lists only real countries, once each', () => {
		expect(DIALLING_COUNTRIES.filter((c) => !isCountry(c))).toEqual([]);
		expect(new Set(DIALLING_COUNTRIES).size).toBe(DIALLING_COUNTRIES.length);
	});

	it('knows calling codes', () => {
		expect(['US', 'GB', 'FR', 'NZ', 'IE'].map(callingCode)).toEqual(['1', '44', '33', '64', '353']);
		expect(callingCode(undefined)).toBeUndefined();
	});

	it('reads a national number in the chosen country', () => {
		expect(internationalNumber('(555) 555-0100', 'US')).toBe('+15555550100');
		expect(internationalNumber('1 555 555 0100', 'CA')).toBe('+15555550100');
		expect(internationalNumber('020 7946 0000', 'GB')).toBe('+442079460000');
		expect(internationalNumber('06 1234 5678', 'IT')).toBe('+390612345678');
		expect(internationalNumber('00 33 1 23 45 67 89', 'GB')).toBe('+33123456789');
	});

	it('assumes nothing without a country, and keeps a number that has its code', () => {
		expect(internationalNumber('(555) 555-0100')).toBeUndefined();
		expect(internationalNumber('+44 20 7946 0000', 'US')).toBe('+442079460000');
		expect(internationalNumber('555 0100', 'US')).toBeUndefined();
		expect(internationalNumber('', 'US')).toBeUndefined();
	});
});

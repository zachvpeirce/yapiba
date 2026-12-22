import { describe, expect, it, afterEach } from 'vitest';
import { defaultGeneral, setGeneral } from './general.ts';
import { emptyContact, splitName } from './contact.ts';
import { contactIndex, e164, handleOf, numberInId, sameHandle } from './handles.ts';
import type { Person } from './types.ts';

// Bare numbers below are North American.
setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });

const person = (id: string, name: string, phones: string[] = []): Person => ({
	...emptyContact(),
	id,
	name: splitName(name),
	phones: phones.map((value) => ({ value })),
	tier: 'Friend',
	about: '',
	identities: [],
	notes: []
});

describe('Google Voice ids', () => {
	it('reads the number from the id, and only there', () => {
		const id = '@googlevoice_15555550101:beeper.local';
		expect(numberInId(id)).toBe('+15555550101');
		expect(handleOf('Google Voice', { id, fullName: 'Alex Rivera' })).toEqual({
			handle: '+15555550101',
			normalised: '+15555550101',
			name: 'Alex Rivera'
		});
		// Never read that way on other networks.
		expect(handleOf('Instagram', { id, fullName: 'Alex' }).normalised).toBe(`id:${id}`);
	});

	it('guesses nothing when two numbers are in an id and the name settles neither', () => {
		const id = 'gv.15555550101.15555550102';
		expect(numberInId(id)).toBe('');
		expect(numberInId(id, '(555) 555-0102')).toBe('+15555550102');
		expect(numberInId('short-12345')).toBe('');
	});

	it('lowercases a username and drops the @', () => {
		expect(handleOf('Instagram', { id: 'x', username: '@Test_Priya' }).normalised).toBe(
			'test_priya'
		);
		expect(sameHandle('@test_priya', 'test_priya')).toBe(true);
		expect(sameHandle('(555) 555-0101', '+15555550101')).toBe(true);
	});
});

describe('matching a contact', () => {
	const alex = person('alex', 'Alex Rivera', ['(555) 555-0101']);
	const sam = person('sam', 'Sam Okafor', ['+1 555 555 0103']);
	const pat = person('pat', 'Pat Okafor', ['555-555-0103']);
	const match = contactIndex([alex, sam, pat]);
	const handle = (normalised: string, name = '') => ({ handle: normalised, normalised, name });

	it('links a number held by exactly one contact', () => {
		expect(match('Google Voice', handle('+15555550101'))).toEqual({
			link: 'alex',
			candidates: []
		});
	});

	it('asks when the number is on two contacts', () => {
		expect(match('Google Voice', handle('+15555550103'))).toEqual({
			candidates: ['sam', 'pat']
		});
	});

	it('asks when only the name matches', () => {
		expect(match('Google Voice', handle('+15555550999', 'alex rivera'))).toEqual({
			candidates: ['alex']
		});
	});

	it('never repeats a link you said no to', () => {
		expect(match('Google Voice', handle('+15555550101'), ['alex'])).toEqual({ candidates: [] });
	});

	it('leaves a stranger alone', () => {
		expect(match('Google Voice', handle('+15555550999', '+1 555 555 0999'))).toEqual({
			candidates: []
		});
	});
});

describe('the owner’s phone country', () => {
	afterEach(() => setGeneral({ ...defaultGeneral(), phoneCountry: 'US' }));

	it('assumes no country when none is set', () => {
		setGeneral(defaultGeneral());
		expect(e164('555-555-0100')).toBe('');
		expect(e164('+1 555 555 0100')).toBe('+15555550100');
		expect(e164('15555550100')).toBe('+15555550100');
	});

	it('reads a number written without a calling code', () => {
		setGeneral({ ...defaultGeneral(), phoneCountry: 'GB' });
		expect(e164('07911 123456')).toBe('+447911123456');
		expect(e164('+1 555 555 0100')).toBe('+15555550100');
		// Digits in an id already carry their code.
		expect(numberInId('x.447911123456.y')).toBe('+447911123456');
	});
});

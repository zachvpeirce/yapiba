import { describe, expect, it } from 'vitest';
import {
	addressOf,
	badTitle,
	cannotStart,
	fairShare,
	lacking,
	ownerOf,
	strangerAddress,
	typedAddress
} from './newChat.ts';
import type { Person } from './types.ts';

const person = (name: string, extra: Partial<Person> = {}) =>
	({
		id: name,
		name: { given: name },
		phones: [],
		identities: [],
		...extra
	}) as unknown as Person;

const alex = person('Alex', {
	phones: [{ value: '+15555550101' }, { value: '+15555550102', primary: true }]
});
const sam = person('Sam', {
	identities: [{ channel: 'Telegram', handle: '@made_up_sam' }] as Person['identities']
});

describe('finding someone on a network', () => {
	it('takes the main number, else the primary one', () => {
		expect(addressOf(alex, 'WhatsApp')).toEqual({ phone: '+15555550102' });
		expect(addressOf({ ...alex, mainNumber: '+15555550101' }, 'Signal')).toEqual({
			phone: '+15555550101'
		});
	});

	it('takes a username only where one finds people', () => {
		expect(addressOf(sam, 'Telegram')).toEqual({ username: 'made_up_sam' });
		expect(addressOf(sam, 'WhatsApp')).toBeUndefined();
	});

	it('leaves other networks to their own apps', () => {
		expect(addressOf(alex, 'Instagram')).toBeUndefined();
		expect(cannotStart('Instagram', [alex])).toBe('Start it in Instagram. It will show up here.');
	});

	it('says who is missing, and how many fit', () => {
		expect(cannotStart('WhatsApp', [alex, sam])).toBe('No phone number for Sam.');
		expect(cannotStart('Google Voice', Array(8).fill(alex))).toContain('at most 7');
		expect(cannotStart('WhatsApp', [alex])).toBeUndefined();
	});

	it('asks for a group name where the network needs one', () => {
		expect(badTitle('WhatsApp', ' ')).toBe('Give the group a name.');
		expect(badTitle('Signal', 'x'.repeat(33))).toContain('32');
		expect(badTitle('Google Messages', '')).toBeUndefined();
		expect(badTitle('Google Voice', '')).toBeUndefined();
	});
});

describe('someone who is not a saved contact', () => {
	it('takes a typed number, or a username only where one finds people', () => {
		expect(typedAddress('WhatsApp', '+1 (555) 555-0123')).toEqual({ phone: '+15555550123' });
		expect(typedAddress('Telegram', '@made_up')).toEqual({ username: 'made_up' });
		expect(typedAddress('WhatsApp', '@made_up')).toBeUndefined();
		expect(typedAddress('WhatsApp', 'Alex')).toBeUndefined();
		expect(typedAddress('WhatsApp', '12345')).toBeUndefined();
		expect(typedAddress('Instagram', '+15555550123')).toBeUndefined();
	});

	it('finds a found person by number, else by username where that works', () => {
		expect(strangerAddress('Signal', { name: 'Kim', phone: '+15555550199' })).toEqual({
			phone: '+15555550199'
		});
		expect(strangerAddress('Telegram', { name: 'Kim', username: '@kim_made_up' })).toEqual({
			username: 'kim_made_up'
		});
		expect(strangerAddress('Signal', { name: 'Kim', username: 'kim' })).toBeUndefined();
	});

	it('says who is missing for a mix of saved and found people', () => {
		expect(
			lacking('WhatsApp', [
				{ name: 'Alex', address: { phone: '+15555550101' } },
				{ name: 'Kim', address: undefined }
			])
		).toBe('No phone number for Kim.');
	});

	it('knows when a number or username is a saved contact, however it is written', () => {
		const kim = person('Kim', { phones: [{ value: '(555) 555-0199', e164: '+15555550199' }] });
		expect(ownerOf([alex, kim], { phone: '+15555550199' }, 'WhatsApp')?.id).toBe('Kim');
		// Not only the main number counts.
		expect(ownerOf([alex, kim], { phone: '+15555550101' }, 'WhatsApp')?.id).toBe('Alex');
		expect(ownerOf([alex, kim], { phone: '+15555550000' }, 'WhatsApp')).toBeUndefined();
		expect(ownerOf([sam], { username: 'MADE_UP_SAM' }, 'Telegram')?.id).toBe('Sam');
		expect(ownerOf([sam], { username: 'made_up_sam' }, 'Signal')).toBeUndefined();
	});
});

describe('showing results from several networks', () => {
	it('takes one from each in turn, keeping the order', () => {
		const rows = ['w1', 'w2', 'w3', 'w4', 's1', 't1'];
		const key = (r: string) => r[0];
		expect(fairShare(rows, key, 4)).toEqual(['w1', 'w2', 's1', 't1']);
		expect(fairShare(rows, key, 20)).toEqual(rows);
		expect(fairShare([], key, 3)).toEqual([]);
	});
});

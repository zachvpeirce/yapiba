import { beforeAll, describe, expect, it } from 'vitest';
import { emptyContact, splitName } from './contact.ts';
import { defaultGeneral, setGeneral } from './general.ts';
import { readBirthday } from './people.ts';
import {
	applyDraft,
	draftOf,
	draftProblem,
	fromWays,
	guessKind,
	isChanged,
	toWays,
	type Way
} from './profileEdit.ts';
import type { ChannelIdentity, Person } from './types.ts';

beforeAll(() => setGeneral({ ...defaultGeneral(), phoneCountry: 'US' }));

let ids = 0;
const newId = () => `new-${++ids}`;
const identity = (id: string, channel: string, handle: string, more = {}): ChannelIdentity => ({
	id,
	channel,
	handle,
	preferred: false,
	confirmed: true,
	...more
});

const someone = (): Person => ({
	...emptyContact(),
	id: 'p',
	name: splitName('Jordan Avery'),
	phones: [
		{ value: '+1 704-555-0142', type: 'mobile', e164: '+17045550142', primary: true },
		{ value: '+1 704-555-0199', type: 'work' }
	],
	emails: [{ value: 'jordan@example.com' }],
	tier: 'Close',
	about: 'Gym',
	identities: [
		identity('v', 'Google Voice', '+17045550142', { preferred: true }),
		identity('s', 'SMS', '+17045550142'),
		identity('i', 'Instagram', 'jordan_avery')
	],
	notes: []
});

const shown = (ways: Way[]) => ways.map((w) => [w.kind, w.value]);
const without = (who: Person, ...keys: string[]) =>
	fromWays(
		who,
		toWays(who).map((w) => ({ ...w, removed: keys.includes(w.key) })),
		newId
	);

describe('rows', () => {
	it('shows a number once per app, and on its own only without one', () => {
		expect(shown(toWays(someone()))).toEqual([
			['Google Voice', '+17045550142'],
			['SMS', '+17045550142'],
			['Instagram', 'jordan_avery'],
			['@phone', '+1 704-555-0199'],
			['@email', 'jordan@example.com']
		]);
		expect(toWays(someone())[0].label).toBe('mobile');
	});

	it('keeps your number in view beside an unchecked guess at it', () => {
		const who = someone();
		who.identities = [identity('g', 'WhatsApp', '+17045550199', { confirmed: false })];
		expect(shown(toWays(who))).toContainEqual(['@phone', '+1 704-555-0199']);
	});

	it('changes nothing when nothing was changed', () => {
		const who = someone();
		const { mainNumber: _main, ...lists } = fromWays(who, toWays(who), newId);
		expect(lists).toEqual({
			identities: who.identities,
			phones: who.phones,
			emails: who.emails,
			urls: [],
			addresses: []
		});
	});

	it('keeps a number when its apps are removed, and drops it with its own row', () => {
		expect(without(someone(), 'v').phones).toHaveLength(2);
		expect(without(someone(), 'v').identities[0]).toMatchObject({ id: 's', preferred: true });
		expect(without(someone(), 'v', 's').phones).toEqual(someone().phones);
		expect(without(someone(), 'phones-1').phones.map((p) => p.type)).toEqual(['mobile']);
	});

	it('forgets the main number once it is gone', () => {
		const who = { ...someone(), mainNumber: '+17045550199' };
		expect(without(who, 'v').mainNumber).toBe('+17045550199');
		expect(without(who, 'phones-1').mainNumber).toBeUndefined();
	});

	it('keeps the number when its only app row becomes a plain phone', () => {
		const who = someone();
		who.identities = [who.identities[0]];
		const ways = toWays(who).map((w) => (w.key === 'v' ? { ...w, kind: '@phone' } : w));
		const reach = fromWays(who, ways, newId);
		expect(reach.identities).toEqual([]);
		expect(reach.phones).toEqual(who.phones);
	});

	it('follows a corrected number, keeping the old one only while something has it', () => {
		const who = someone();
		const change = (keys: string[]) =>
			fromWays(
				who,
				toWays(who).map((w) => (keys.includes(w.key) ? { ...w, value: '+17045550000' } : w)),
				newId
			);
		expect(change(['v', 's']).phones[0]).toEqual({
			value: '+17045550000',
			type: 'mobile',
			primary: true
		});
		// SMS still has the old one, so it stays.
		expect(change(['v']).phones[0].e164).toBe('+17045550142');
	});

	it('adds a new number or address to the contact, not a new app handle', () => {
		const who = someone();
		const added = (kind: string, value: string): Way => ({
			key: `add-${value}`,
			kind,
			value,
			label: '',
			preferred: false
		});
		const reach = fromWays(
			who,
			[...toWays(who), added('@phone', '+17045550177'), added('Telegram', 'jordy')],
			newId
		);
		expect(reach.phones.map((p) => p.value)).toContain('+17045550177');
		expect(reach.identities.at(-1)).toMatchObject({ channel: 'Telegram', handle: 'jordy' });
		expect(reach.emails).toEqual(who.emails);
	});

	it('moves a row to another kind without losing it', () => {
		const who = someone();
		who.urls = [{ value: 'me@example.org' }];
		who.addresses = [{ formatted: '555-0100 Juniper Way' }];
		const ways = toWays(who).map((w) =>
			w.key === 'urls-0'
				? { ...w, kind: '@email' }
				: w.key === 'addresses-0'
					? { ...w, kind: '@website' }
					: w
		);
		const reach = fromWays(who, ways, newId);
		expect(reach.emails.map((e) => e.value)).toEqual(['jordan@example.com', 'me@example.org']);
		expect(reach.urls.map((u) => u.value)).toEqual(['555-0100 Juniper Way']);
		expect(reach.addresses).toEqual([]);
	});

	it('removes a plain number even beside an unchecked guess at it', () => {
		const who = someone();
		who.identities = [identity('g', 'WhatsApp', '+17045550199', { confirmed: false })];
		expect(without(who, 'phones-1').phones.map((p) => p.type)).toEqual(['mobile']);
	});

	it('knows a number or an address from what was typed', () => {
		expect(guessKind('+1 704-555-0142')).toBe('@phone');
		expect(guessKind('a@example.com')).toBe('@email');
		expect(guessKind('@jordy')).toBe('');
	});
});

describe('the draft', () => {
	it('writes only what you changed, and says what it was', () => {
		const base = someone();
		const draft = draftOf(base);
		expect(isChanged(draft, base)).toBe(false);
		draft.tier = 'Friend';
		const who = { ...someone(), about: 'Changed elsewhere' };
		expect(applyDraft(who, base, draft, newId)).toEqual({ tier: 'Close' });
		expect(who).toMatchObject({ tier: 'Friend', about: 'Changed elsewhere' });
	});

	it('keeps a chat linked while you were typing', () => {
		const base = someone();
		const draft = draftOf(base);
		draft.ways = draft.ways.filter((w) => w.key !== 'i');
		const who = someone();
		who.identities.push(identity('t', 'Telegram', 'jordy'));
		applyDraft(who, base, draft, newId);
		expect(who.identities.map((i) => i.id)).toEqual(['v', 's', 't']);
	});

	it('keeps a website and an address that arrived while you were typing', () => {
		const base = someone();
		const draft = draftOf(base);
		draft.ways = draft.ways.filter((w) => w.key !== 'i');
		const who = someone();
		who.urls = [{ value: 'example.org' }];
		who.addresses = [{ formatted: '1 Juniper Way' }];
		applyDraft(who, base, draft, newId);
		expect(who.urls).toEqual([{ value: 'example.org' }]);
		expect(who.addresses).toEqual([{ formatted: '1 Juniper Way' }]);
	});

	it('takes a new default as the main number', () => {
		const who = someone();
		who.identities.push(identity('w', 'WhatsApp', '+17045550199'));
		const base = structuredClone(who);
		const draft = draftOf(base);
		for (const w of draft.ways) w.preferred = w.key === 'w';
		applyDraft(who, base, draft, newId);
		expect(who.mainNumber).toBe('+17045550199');
		expect(who.identities.find((i) => i.preferred)?.id).toBe('w');
	});

	it('says what stops a save', () => {
		const draft = draftOf(someone());
		draft.ways.push({ key: 'n', kind: '', value: '@jordy', label: '', preferred: false });
		expect(draftProblem(draft)).toContain('@jordy');
		draft.ways.pop();
		draft.birthday = { month: 2, day: 30, year: null };
		expect(draftProblem(draft)).toBe('Birthday: Pick a real month and day.');
	});

	it('reads a birthday as typed', () => {
		expect(readBirthday({ month: 0, day: null, year: 1990 })).toBeUndefined();
		expect(readBirthday({ month: 3, day: null, year: null })).toBeNull();
		expect(readBirthday({ month: 3, day: 14, year: null })).toEqual({ month: 3, day: 14 });
		expect(readBirthday({ month: 3, day: 14, year: 12 })).toBeNull();
	});
});

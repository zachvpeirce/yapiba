import { describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from './general.ts';
import {
	applyToPerson,
	differing,
	emptySynced,
	fromPerson,
	merge,
	newPerson,
	planLinks,
	type Synced
} from './contacts-sync.ts';
import { fromRecord, toExternal, toGoogle } from './google-sync.ts';
import type { GooglePerson } from './google.ts';

// Bare numbers below are North American.
setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });

// Made-up contact.
const record: GooglePerson = {
	resourceName: 'people/c1',
	etag: 'e1',
	names: [{ givenName: 'Taylor', familyName: 'Example', unstructuredName: 'Taylor Example' }],
	phoneNumbers: [{ value: '(555) 555-0100', canonicalForm: '+15555550100', type: 'mobile' }],
	addresses: [
		{ formattedValue: '1 Test St, Boston', type: 'home', city: 'Boston' } as NonNullable<
			GooglePerson['addresses']
		>[number]
	],
	memberships: [
		{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/myContacts' } },
		{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/a1' } }
	],
	userDefined: [
		{ key: 'instagram id', value: 'taylor.ex' },
		{ key: 'Shoe size', value: '9' }
	]
};
const groups = { 'contactGroups/a1': 'Neighbors', 'contactGroups/b2': 'Climbing' };
const remote = () => fromRecord(record, groups);
let n = 0;
const id = () => `new-${++n}`;
const person = (over: Partial<Synced> = {}) => newPerson('p1', { ...remote(), ...over }, id);

describe('reading a contact', () => {
	it('takes chat IDs from custom fields and ignores other custom fields', () => {
		expect(remote().chatIds).toEqual([{ channel: 'Instagram', value: 'taylor.ex' }]);
		expect(person().identities[0]).toMatchObject({ channel: 'Instagram', preferred: true });
		expect(person().tier).toBe('Dormant');
	});

	it('round-trips with nothing to change', () => {
		expect(differing(fromPerson(person()), remote())).toEqual([]);
	});
});

describe('merging', () => {
	const base = remote();

	it('takes a change from either side', () => {
		const local = { ...base, nickname: 'Tay' };
		const there = { ...base, googleNote: 'From the phone' };
		expect(merge(base, local, there)).toMatchObject({
			nickname: 'Tay',
			googleNote: 'From the phone'
		});
	});

	it('lets Google win when both changed the same field', () => {
		const local = { ...base, nickname: 'Here' };
		const there = { ...base, nickname: 'There' };
		expect(merge(base, local, there).nickname).toBe('There');
	});

	it('keeps labels and chat IDs added on both sides, and honours removals', () => {
		const local = { ...base, labels: ['Neighbors', 'Climbing'], chatIds: [] };
		const there = {
			...base,
			chatIds: [...base.chatIds, { channel: 'Signal' as const, value: '+15555550100' }]
		};
		const merged = merge(base, local, there);
		expect(merged.labels).toEqual(['Neighbors', 'Climbing']);
		expect(merged.chatIds).toEqual([{ channel: 'Signal', value: '+15555550100' }]);
	});

	it('on a first link keeps whatever only one side has', () => {
		const local = { ...emptySynced(), name: { given: 'Tay' }, nickname: 'T' };
		const merged = merge(emptySynced(), local, base);
		expect(merged.nickname).toBe('T');
		expect(merged.name.given).toBe('Taylor');
		expect(merged.phones).toHaveLength(1);
	});

	it('never touches what only Yapiba knows', () => {
		const mine = { ...person(), tier: 'Close' as const, about: 'Neighbour' };
		const after = applyToPerson(mine, { ...remote(), nickname: 'Tay' }, id);
		expect(after).toMatchObject({ tier: 'Close', about: 'Neighbour', nickname: 'Tay' });
	});

	it('does not send an unchecked handle to Google', () => {
		const mine = person();
		mine.identities.push({
			id: 'x',
			channel: 'WhatsApp',
			handle: 'guess',
			preferred: false,
			confirmed: false
		});
		expect(fromPerson(mine).chatIds).toHaveLength(1);
		expect(applyToPerson(mine, remote(), id).identities).toHaveLength(2);
	});
});

describe('writing back', () => {
	it('keeps the parts of Google’s record we do not model', () => {
		const wanted: Synced = {
			...remote(),
			name: { given: 'Tay', family: 'Example' },
			labels: ['Climbing'],
			chatIds: [{ channel: 'WhatsApp', value: '+15555550100' }]
		};
		const body = toGoogle(record, wanted, ['name', 'addresses', 'labels', 'chatIds'], groups, 'p1');
		expect(body.names).toEqual([expect.objectContaining({ givenName: 'Tay' })]);
		expect(body.names).not.toEqual([
			expect.objectContaining({ unstructuredName: 'Taylor Example' })
		]);
		expect(body.addresses).toEqual([expect.objectContaining({ city: 'Boston' })]);
		expect(body.memberships).toEqual([
			{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/myContacts' } },
			{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/b2' } }
		]);
		expect(body.userDefined).toEqual([
			{ key: 'Shoe size', value: '9' },
			{ key: 'WhatsApp ID', value: '+15555550100' }
		]);
		expect(body.clientData).toEqual([{ key: 'yapibaId', value: 'p1' }]);
		expect(body).not.toHaveProperty('phoneNumbers');
	});
});

describe('pairing people with contacts', () => {
	const contact = (resourceName: string, name: string, phone?: string) => {
		const raw: GooglePerson = {
			resourceName,
			names: [{ givenName: name }],
			phoneNumbers: phone ? [{ value: phone }] : []
		};
		return toExternal(raw, {});
	};
	const someone = (pid: string, name: string, phone?: string) =>
		newPerson(
			pid,
			{ ...emptySynced(), name: { given: name }, phones: phone ? [{ value: phone }] : [] },
			id
		);

	it('links on one shared number, adds the rest and creates the rest', () => {
		const plan = planLinks(
			[someone('a', 'Al', '555-555-0101'), someone('b', 'Bo')],
			[contact('people/1', 'Albert', '+1 (555) 555-0101'), contact('people/2', 'Cy')]
		);
		expect(plan.link).toEqual([{ personId: 'a', externalId: 'people/1' }]);
		expect(plan.add).toEqual(['people/2']);
		expect(plan.create).toEqual(['b']);
	});

	it('asks about a name-only match, then does what you said', () => {
		const people = [someone('a', 'Al')];
		const contacts = [contact('people/1', 'Al')];
		const plan = planLinks(people, contacts);
		expect(plan.ask).toEqual([{ personId: 'a', externalId: 'people/1' }]);
		expect([plan.add, plan.create, plan.link]).toEqual([[], [], []]);

		expect(planLinks(people, contacts, { a: 'people/1' }).link).toHaveLength(1);
		const different = planLinks(people, contacts, { a: 'new' });
		expect([different.add, different.create]).toEqual([['people/1'], ['a']]);
	});

	it('asks when a number is shared', () => {
		const plan = planLinks(
			[someone('a', 'Al', '555-555-0101')],
			[contact('people/1', 'Mum', '5555550101'), contact('people/2', 'Dad', '5555550101')]
		);
		expect(plan.link).toEqual([]);
		expect(plan.ask).toHaveLength(1);
		expect(plan.add).toEqual(['people/2']);
	});
});

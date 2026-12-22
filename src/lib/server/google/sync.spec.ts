import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { emptyContact } from '../../contact.ts';
import type { Person } from '../../types.ts';
import { openDb, type Db } from '../db/index.ts';
import { googleConnection } from '../db/schema.ts';
import { ensureUser, load, save } from '../records.ts';
import { standIn } from './standin.ts';
import { runSync, TooManyRemoved } from './sync.ts';

// Bare numbers below are North American.
setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });

let db: Db;
let owners = 0;

beforeAll(async () => {
	db = await openDb({});
	setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });
});

const someone = (id: string, given: string, extra: Partial<Person> = {}): Person => ({
	...emptyContact(),
	id,
	name: { given },
	tier: 'Friend',
	about: '',
	identities: [],
	notes: [],
	...extra
});

/** A fresh owner, connected and switched on. */
async function setup(google = standIn(), people: Person[] = [], enabled = true) {
	const owner = `o${++owners}`;
	await ensureUser(db, { id: owner, name: owner, email: `${owner}@example.com` });
	await db.insert(googleConnection).values({ ownerId: owner, refreshToken: 'x', enabled });
	await save(
		db,
		owner,
		people.map((record) => ({ kind: 'person' as const, version: 0, record }))
	);
	const run = (options = {}) => runSync(db, owner, google.api, options);
	const here = async () => (await load(db, owner)).people;
	async function edit(id: string, change: Partial<Person>) {
		const { people, versions } = await load(db, owner);
		const record = { ...people.find((p) => p.id === id)!, ...change };
		await save(db, owner, [{ kind: 'person', version: versions[`person:${id}`], record }]);
	}
	return { owner, google, run, here, edit };
}

const taylor = {
	resourceName: 'people/c1',
	names: [{ givenName: 'Taylor' }],
	phoneNumbers: [{ value: '555-555-0100' }],
	userDefined: [{ key: 'Instagram ID', value: 'taylor.ex' }]
};

describe('syncing with Google Contacts', () => {
	it('previews without changing anything on either side', async () => {
		const t = await setup(standIn([taylor]), [someone('a', 'Sam')], false);
		const report = await t.run({ preview: true });
		expect(report).toMatchObject({ added: 1, created: 1 });
		expect(await t.here()).toHaveLength(1);
		expect(t.google.writes).toEqual([]);
		expect(await t.run()).toBeUndefined();
	});

	it('brings contacts in, sends new people out, and then has nothing to do', async () => {
		const t = await setup(standIn([taylor]), [someone('a', 'Sam', { labels: ['Climbing'] })]);
		await t.run();
		const people = await t.here();
		expect(people.map((p) => p.name.given).sort()).toEqual(['Sam', 'Taylor']);
		expect(people.find((p) => p.name.given === 'Taylor')!.identities[0].handle).toBe('taylor.ex');
		expect(t.google.all()).toHaveLength(2);
		expect(t.google.writes).toEqual(['createGroup', 'create']);

		const report = await t.run();
		expect(report).toMatchObject({ added: 0, created: 0, updatedHere: 0, updatedThere: 0 });
		expect(t.google.writes).toHaveLength(2);
		expect(await t.here()).toHaveLength(2);
	});

	it('moves edits both ways and keeps private fields here', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await t.edit('google-c1', { tier: 'Close', nickname: 'Tay' });
		t.google.edit('people/c1', { names: [{ givenName: 'Tyler' }] });
		await t.run();

		const [person] = await t.here();
		expect(person).toMatchObject({ name: { given: 'Tyler' }, nickname: 'Tay', tier: 'Close' });
		expect(t.google.get('people/c1').nicknames).toEqual([{ value: 'Tay' }]);
		expect(t.google.writes).toEqual(['update people/c1 nicknames,clientData']);
		expect(JSON.stringify(t.google.get('people/c1'))).not.toContain('Close');
	});

	it('removes a chat ID from Google when it is removed here', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await t.edit('google-c1', { identities: [] });
		await t.run();
		expect(t.google.get('people/c1').userDefined).toEqual([]);
		await t.run();
		expect((await t.here())[0].identities).toEqual([]);
	});

	it('links someone already here by phone instead of copying them', async () => {
		const mine = someone('a', 'Tay', { phones: [{ value: '(555) 555-0100' }], about: 'Gym' });
		const t = await setup(standIn([taylor]), [mine]);
		expect(await t.run()).toMatchObject({ linked: 1, added: 0, created: 0 });
		const people = await t.here();
		expect(people).toHaveLength(1);
		expect(people[0]).toMatchObject({ id: 'a', about: 'Gym', name: { given: 'Taylor' } });
	});

	it('archives, and never recreates, someone deleted in Google', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		t.google.remove('people/c1');
		expect(await t.run()).toMatchObject({ archived: 1, created: 0 });
		expect((await t.here())[0].archivedAt).toBeInstanceOf(Date);
		await t.edit('google-c1', { archivedAt: undefined });
		expect(await t.run()).toMatchObject({ archived: 0, created: 0 });
		expect(t.google.writes).toEqual([]);
	});

	it('does nothing to Google when someone is archived here', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await t.edit('google-c1', { archivedAt: new Date() });
		await t.run();
		expect(t.google.writes).toEqual([]);
	});

	it('rereads a contact that changed under us, then merges', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await t.edit('google-c1', { nickname: 'Tay' });
		// Changed in Google, but not yet visible to an incremental read.
		const real = t.google.api.listContacts;
		t.google.edit('people/c1', { biographies: [{ value: 'On the phone' }] });
		t.google.api.listContacts = async () => ({ people: [], syncToken: '0' });
		await t.run();
		t.google.api.listContacts = real;
		await t.run();
		expect((await t.here())[0]).toMatchObject({ nickname: 'Tay', googleNote: 'On the phone' });
		expect(t.google.get('people/c1').nicknames).toEqual([{ value: 'Tay' }]);
	});

	it('reads everything again when the sync token has expired', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await db
			.update(googleConnection)
			.set({ syncToken: 'expired' })
			.where(eq(googleConnection.ownerId, t.owner));
		await expect(t.run()).resolves.toMatchObject({ added: 0, archived: 0 });
	});

	it('stops rather than archive most people, as with the wrong account', async () => {
		const many = Array.from({ length: 8 }, (_, i) => ({
			resourceName: `people/m${i}`,
			names: [{ givenName: `Person ${i}` }]
		}));
		const t = await setup(standIn(many));
		await t.run();
		await db
			.update(googleConnection)
			.set({ syncToken: null })
			.where(eq(googleConnection.ownerId, t.owner));
		await expect(runSync(db, t.owner, standIn().api)).rejects.toThrow(TooManyRemoved);
		expect((await t.here()).some((p) => p.archivedAt)).toBe(false);
	});

	it('follows a contact that Google merged or renamed', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		t.google.remove('people/c1');
		t.google.add({
			...taylor,
			resourceName: 'people/c9',
			metadata: { previousResourceNames: ['people/c1'] }
		});
		expect(await t.run()).toMatchObject({ added: 0, archived: 0, created: 0 });
		expect(await t.here()).toHaveLength(1);
	});

	const two = (primary: number) =>
		['555-555-0100', '555-555-0199'].map((value, i) => ({
			value,
			metadata: { primary: i === primary, sourcePrimary: i === primary }
		}));
	const marked = (record: { phoneNumbers?: { metadata?: { sourcePrimary?: boolean } }[] }) =>
		record.phoneNumbers!.map((p) => !!p.metadata?.sourcePrimary);

	it('makes the number you chose primary in Google, once', async () => {
		const t = await setup(standIn([{ ...taylor, phoneNumbers: two(0) }]));
		await t.run();
		// Google's own pick is not a choice of yours.
		expect((await t.here())[0].mainNumber).toBeUndefined();

		await t.edit('google-c1', { mainNumber: '+15555550199' });
		expect(await t.run()).toMatchObject({ updatedThere: 1 });
		expect(marked(t.google.get('people/c1'))).toEqual([false, true]);
		const written = t.google.writes.length;
		expect(await t.run()).toMatchObject({ updatedThere: 0, updatedHere: 0 });
		expect(t.google.writes).toHaveLength(written);
	});

	it('takes a new primary number from Google, over an older choice', async () => {
		const t = await setup(standIn([{ ...taylor, phoneNumbers: two(0) }]));
		await t.run();
		await t.edit('google-c1', { mainNumber: '+15555550100' });
		await t.run();
		t.google.edit('people/c1', { phoneNumbers: two(1) });
		await t.run();

		const [person] = await t.here();
		expect(person.mainNumber).toContain('0199');
		expect(person.phones.map((p) => !!p.primary)).toEqual([false, true]);
		expect(marked(t.google.get('people/c1'))).toEqual([false, true]);

		// Taken once: a choice made afterwards is yours again.
		await t.edit('google-c1', { mainNumber: '+15555550100' });
		await t.run();
		expect(marked(t.google.get('people/c1'))).toEqual([true, false]);
	});

	it('does not add a number to Google just because it is the main one here', async () => {
		const t = await setup(standIn([taylor]));
		await t.run();
		await t.edit('google-c1', { mainNumber: '+15555550177' });
		expect(await t.run()).toMatchObject({ updatedThere: 0 });
		expect(t.google.get('people/c1').phoneNumbers).toHaveLength(1);
	});
});

import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { emptyContact } from '../../contact.ts';
import type { Person } from '../../types.ts';
import { openDb, type Db } from '../db/index.ts';
import { carddavConnection } from '../db/schema.ts';
import { ensureUser, load, save } from '../records.ts';
import { cardDav } from './client.ts';
import { cleanUrl, connect, run } from './connection.ts';
import { LOGIN, standIn } from './standin.ts';
import { runSync } from './sync.ts';
import { parseXml, findAll } from './xml.ts';

let db: Db;
let owners = 0;
const open: { close: () => unknown }[] = [];

beforeAll(async () => {
	db = await openDb({});
});
afterEach(async () => {
	for (const server of open.splice(0)) await server.close();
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

const card = (uid: string, name: string, ...lines: string[]) =>
	[
		'BEGIN:VCARD',
		'VERSION:3.0',
		`UID:${uid}`,
		`N:;${name};;;`,
		`FN:${name}`,
		...lines,
		'END:VCARD',
		''
	].join('\r\n');

const taylor = card(
	't1',
	'Taylor',
	'TEL;TYPE=CELL:555-555-0100',
	'X-CUSTOM;A=b:keep me',
	'PHOTO;ENCODING=b;TYPE=JPEG:aGVsbG8='
);

/** A fresh owner, connected to a pretend server and switched on. */
async function setup(cards: Record<string, string>, people: Person[] = [], enabled = true) {
	const owner = `d${++owners}`;
	await ensureUser(db, { id: owner, name: owner, email: `${owner}@example.com` });
	const server = await standIn(cards);
	open.push(server);
	await connect(db, owner, { url: server.url, ...LOGIN });
	await db.update(carddavConnection).set({ enabled }).where(eq(carddavConnection.ownerId, owner));
	await save(
		db,
		owner,
		people.map((record) => ({ kind: 'person' as const, version: 0, record }))
	);
	const sync = (options = {}) =>
		runSync(db, owner, cardDav({ url: server.url, ...LOGIN }), options);
	const here = async () => (await load(db, owner)).people;
	async function edit(given: string, change: Partial<Person>) {
		const { people, versions } = await load(db, owner);
		const person = people.find((p) => p.name.given === given)!;
		const record = { ...person, ...change };
		await save(db, owner, [{ kind: 'person', version: versions[`person:${person.id}`], record }]);
	}
	return { owner, server, sync, here, edit };
}

describe('syncing with a CardDAV server', () => {
	it('previews without changing anything on either side', async () => {
		const t = await setup({ 't.vcf': taylor }, [someone('a', 'Sam')], false);
		expect(await t.sync({ preview: true })).toMatchObject({ added: 1, created: 1 });
		expect(await t.here()).toHaveLength(1);
		expect(t.server.writes).toEqual([]);
		expect(await t.sync()).toBeUndefined();
	});

	it('brings contacts in, sends new people out, and then has nothing to do', async () => {
		const t = await setup({ 't.vcf': taylor }, [someone('a', 'Sam', { about: 'Private words' })]);
		expect(await t.sync()).toMatchObject({ added: 1, created: 1, failed: 0 });
		expect((await t.here()).map((p) => p.name.given).sort()).toEqual(['Sam', 'Taylor']);
		const made = t.server.names().find((n) => n !== 't.vcf')!;
		expect(t.server.get(made)).toContain('FN:Sam');
		expect(t.server.get(made)).not.toMatch(/Private words|Friend/);

		expect(await t.sync()).toMatchObject({
			added: 0,
			created: 0,
			updatedHere: 0,
			updatedThere: 0
		});
		expect(t.server.writes).toHaveLength(1);
	});

	it('moves edits both ways and keeps what it does not read', async () => {
		const t = await setup({ 't.vcf': taylor });
		await t.sync();
		await t.edit('Taylor', { nickname: 'Tay', tier: 'Close' });
		t.server.put(
			't.vcf',
			t.server.get('t.vcf')!.replace('END:VCARD', 'NOTE:On the phone\r\nEND:VCARD')
		);
		await t.sync();

		const [person] = await t.here();
		expect(person).toMatchObject({ nickname: 'Tay', googleNote: 'On the phone', tier: 'Close' });
		const written = t.server.get('t.vcf')!;
		for (const line of ['NICKNAME:Tay', 'X-CUSTOM;A=b:keep me', 'PHOTO;ENCODING=b', 'NOTE:On']) {
			expect(written).toContain(line);
		}
		expect(written).not.toContain('Close');
		expect(await t.sync()).toMatchObject({ updatedHere: 0, updatedThere: 0 });
	});

	it('links by phone, keeping the numbers of both', async () => {
		const mine = someone('a', 'Tay', {
			phones: [{ value: '(555) 555-0100' }, { value: '555-555-0199' }]
		});
		const t = await setup({ 't.vcf': taylor }, [mine]);
		expect(await t.sync()).toMatchObject({ linked: 1, added: 0, created: 0 });
		const [person] = await t.here();
		expect(person.phones).toHaveLength(2);
		expect(t.server.get('t.vcf')).toContain('555-555-0199');
		expect(await t.sync()).toMatchObject({ updatedHere: 0, updatedThere: 0 });
	});

	it('merges again when the card changed while it was being written', async () => {
		const t = await setup({ 't.vcf': taylor });
		await t.sync();
		await t.edit('Taylor', { nickname: 'Tay' });
		const client = cardDav({ url: t.server.url, ...LOGIN });
		const put = client.put;
		client.put = async (...args) => {
			t.server.put('t.vcf', taylor.replace('END:VCARD', 'NOTE:Meanwhile\r\nEND:VCARD'));
			client.put = put;
			return put(...args);
		};
		expect(await runSync(db, t.owner, client)).toMatchObject({ updatedThere: 0 });
		await t.sync();
		expect((await t.here())[0]).toMatchObject({ nickname: 'Tay', googleNote: 'Meanwhile' });
		expect(t.server.get('t.vcf')).toContain('NICKNAME:Tay');
	});

	it('archives someone deleted there, and never deletes anything', async () => {
		const t = await setup({ 't.vcf': taylor });
		await t.sync();
		t.server.remove('t.vcf');
		expect(await t.sync()).toMatchObject({ archived: 1, created: 0 });
		expect((await t.here())[0].archivedAt).toBeInstanceOf(Date);
		await t.edit('Taylor', { archivedAt: undefined });
		expect(await t.sync()).toMatchObject({ archived: 0, created: 0 });
		expect(t.server.writes).toEqual([]);
		expect(t.server.methods).not.toContain('DELETE');
	});

	it('follows a card filed under a new name', async () => {
		const t = await setup({ 't.vcf': taylor });
		await t.sync();
		t.server.remove('t.vcf');
		t.server.put('renamed.vcf', taylor);
		expect(await t.sync()).toMatchObject({ added: 0, archived: 0, created: 0 });
		expect(await t.here()).toHaveLength(1);
	});

	it('stops rather than archive most people', async () => {
		const many = Object.fromEntries(
			Array.from({ length: 8 }, (_, i) => [`${i}.vcf`, card(`u${i}`, `Person ${i}`)])
		);
		const t = await setup(many);
		await t.sync();
		for (const name of Object.keys(many)) t.server.remove(name);
		await expect(t.sync()).rejects.toThrow(/nothing was changed/);
		expect((await t.here()).some((p) => p.archivedAt)).toBe(false);
	});

	it('says so when the password is wrong', async () => {
		const t = await setup({ 't.vcf': taylor });
		await expect(
			connect(db, t.owner, { url: t.server.url, username: 'tester', password: 'wrong' })
		).rejects.toThrow('user name and password');
		await run(db, t.owner);
	});
});

describe('the address typed', () => {
	it('is https unless it stays nearby', () => {
		expect(cleanUrl('dav.example.com')).toBe('https://dav.example.com/');
		expect(cleanUrl('http://192.168.1.2:5232')).toBe('http://192.168.1.2:5232/');
		expect(() => cleanUrl('http://dav.example.com')).toThrow('https');
		expect(() => cleanUrl('https://me:pw@dav.example.com')).toThrow('own boxes');
	});

	it('knows which IPv6 addresses are nearby', () => {
		for (const host of ['[::1]', '[fd12:3456::1]', '[fc00::2]', '[fe80::1]']) {
			expect(cleanUrl(`http://${host}:5232`)).toBe(`http://${host}:5232/`);
		}
		// Public, or a way of writing a public IPv4 address.
		for (const host of ['[2001:db8::1]', '[2606:4700::1111]', '[::ffff:8.8.8.8]', '[fc::1]']) {
			expect(() => cleanUrl(`http://${host}/`)).toThrow('https');
			expect(cleanUrl(`https://${host}/`)).toContain('https://[');
		}
	});

	it('reads XML whatever the prefixes', () => {
		const xml = parseXml(
			'<?xml version="1.0"?><A:multistatus xmlns:A="DAV:"><response xmlns="DAV:"><href>/a&amp;b</href></response></A:multistatus>'
		);
		expect(findAll(xml, 'DAV:', 'href')[0].text).toBe('/a&b');
	});
});

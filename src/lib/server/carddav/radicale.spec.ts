/**
 * The sync against a real Radicale server, skipped unless `RADICALE_URL` names a throwaway one
 * with the user `tester` / `made-up`. Made-up contacts only.
 */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { emptyContact } from '../../contact.ts';
import { openDb, type Db } from '../db/index.ts';
import { carddavConnection } from '../db/schema.ts';
import { ensureUser, load, save } from '../records.ts';
import type { Person } from '../../types.ts';
import { cardDav } from './client.ts';
import { connect, run } from './connection.ts';

const SERVER = process.env.RADICALE_URL ?? '';
const LOGIN = { username: 'tester', password: 'made-up' };
const BOOK = `${SERVER}/tester/book-${crypto.randomUUID()}/`;
const owner = 'radicale';
let db: Db;

/** What a phone or another program would do to the address book. */
async function other(method: string, address: string, body?: string, type = 'text/vcard') {
	const response = await fetch(address, {
		method,
		headers: {
			authorization: `Basic ${btoa(`${LOGIN.username}:${LOGIN.password}`)}`,
			'content-type': type
		},
		body
	});
	if (!response.ok) throw new Error(`${method} answered ${response.status}`);
	return response.text();
}

const client = () => cardDav({ url: BOOK, ...LOGIN });
async function cards() {
	const listed = await client().list(BOOK);
	return client().read(
		BOOK,
		listed.map((l) => l.href)
	);
}
const cardOf = async (name: string) => (await cards()).find((c) => c.card.includes(name))!;

const here = async () => (await load(db, owner)).people;
const named = async (given: string) => (await here()).find((p) => p.name.given === given)!;
async function edit(given: string, change: Partial<Person>) {
	const { versions } = await load(db, owner);
	const person = await named(given);
	const record = { ...person, ...change };
	await save(db, owner, [{ kind: 'person', version: versions[`person:${person.id}`], record }]);
}
const sync = () => run(db, owner);
const quiet = { added: 0, created: 0, updatedHere: 0, updatedThere: 0, archived: 0, failed: 0 };

const taylor = [
	'BEGIN:VCARD',
	'VERSION:3.0',
	'UID:taylor-1',
	'N:Example;Taylor;;;',
	'FN:Taylor Example',
	'TEL;TYPE=CELL,VOICE:+1 555 555 0100',
	'item1.EMAIL;TYPE=INTERNET:taylor@example.com',
	'item1.X-ABLabel:Boat',
	'ADR;TYPE=HOME:;;1 Test Ave;Springfield;CO;80000;USA',
	'BDAY:1990-03-04',
	'PHOTO;ENCODING=b;TYPE=JPEG:aGVsbG8=',
	'X-CUSTOM;A=b:keep me',
	'END:VCARD',
	''
].join('\r\n');

describe.skipIf(!SERVER)('syncing with Radicale', () => {
	beforeAll(async () => {
		db = await openDb({});
		await ensureUser(db, { id: owner, name: owner, email: 'radicale@example.com' });
		await other(
			'MKCOL',
			BOOK,
			'<?xml version="1.0"?><mkcol xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><set><prop><resourcetype><collection/><C:addressbook/></resourcetype><displayname>Test</displayname></prop></set></mkcol>',
			'application/xml'
		);
		await other('PUT', `${BOOK}taylor.vcf`, taylor);
		const sam: Person = {
			...emptyContact(),
			id: 'sam',
			name: { given: 'Sam', family: 'Sample' },
			phones: [{ value: '+15555550111', type: 'mobile' }],
			labels: ['Climbing, Sunday'],
			birthday: { month: 5, day: 6 },
			googleNote: 'Two lines\nand; punctuation, \\ too. ' + 'é🎈'.repeat(60),
			tier: 'Friend',
			about: 'Private words',
			identities: [],
			notes: []
		};
		await save(db, owner, [{ kind: 'person', version: 0, record: sam }]);
	});

	it('finds the address book from the server address alone', async () => {
		const books = await cardDav({ url: SERVER, ...LOGIN }).books();
		expect(books.map((b) => b.url)).toContain(BOOK);
	});

	it('previews, then syncs both ways and settles', async () => {
		await connect(db, owner, { url: BOOK, ...LOGIN });
		await db
			.update(carddavConnection)
			.set({ enabled: true })
			.where(eq(carddavConnection.ownerId, owner));
		expect(await run(db, owner, { preview: true })).toMatchObject({ added: 1, created: 1 });
		expect(await cards()).toHaveLength(1);

		expect(await sync()).toMatchObject({ added: 1, created: 1, failed: 0 });
		const sam = (await cardOf('FN:Sam Sample')).card;
		expect(sam).not.toMatch(/Private words|Friend/);
		// What Radicale stored reads back as the same contact, so there is nothing more to do.
		expect(await sync()).toMatchObject(quiet);
		expect(await sync()).toMatchObject(quiet);
		expect(await named('Sam')).toMatchObject({
			labels: ['Climbing, Sunday'],
			birthday: { month: 5, day: 6 }
		});
		expect((await named('Sam')).googleNote).toContain('and; punctuation, \\ too.');
	});

	it('writes an edit made here, keeping what it does not read', async () => {
		await edit('Taylor', { nickname: 'Tay', tier: 'Close' });
		expect(await sync()).toMatchObject({ updatedThere: 1, failed: 0 });
		const written = (await cardOf('taylor-1')).card;
		for (const kept of ['NICKNAME:Tay', 'X-CUSTOM', 'keep me', 'aGVsbG8=', 'Boat']) {
			expect(written).toContain(kept);
		}
		expect(await sync()).toMatchObject(quiet);
	});

	it('reads an edit made there', async () => {
		const stored = await cardOf('taylor-1');
		await other(
			'PUT',
			stored.href,
			stored.card.replace('END:VCARD', 'NOTE:On the phone\r\nEND:VCARD')
		);
		expect(await sync()).toMatchObject({ updatedHere: 1, updatedThere: 0 });
		expect(await named('Taylor')).toMatchObject({ googleNote: 'On the phone', nickname: 'Tay' });
	});

	it('is refused a write over a card that has changed', async () => {
		const stored = await cardOf('taylor-1');
		await other('PUT', stored.href, stored.card.replace('On the phone', 'Changed again'));
		expect(await client().put(stored.href, stored.card, stored.etag)).toBe('stale');
		expect(await client().put(stored.href, stored.card)).toBe('stale');
	});

	it('archives someone deleted there and does not put them back', async () => {
		await sync();
		await other('DELETE', (await cardOf('taylor-1')).href);
		expect(await sync()).toMatchObject({ archived: 1, created: 0 });
		expect((await named('Taylor')).archivedAt).toBeInstanceOf(Date);
		expect(await sync()).toMatchObject(quiet);
		expect(await cards()).toHaveLength(1);
		expect(await here()).toHaveLength(2);
	});
});

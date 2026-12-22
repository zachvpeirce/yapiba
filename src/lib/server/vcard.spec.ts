import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../general.ts';
import { emptySynced, fromPerson, type Synced } from '../contacts-sync.ts';
import { openDb, type Db } from './db/index.ts';
import { ensureUser, load, save } from './records.ts';
import {
	exportVcards,
	fileContacts,
	importVcards,
	NotAContactFile,
	parseCards,
	readCard,
	toVcardFile,
	writeCard,
	writeCardText
} from './vcard.ts';

// Bare numbers below are North American.
setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });

// Made-up contacts.
const full: Synced = {
	name: { prefix: 'Dr', given: 'Taylor', middle: 'Q', family: 'Example; Jr, III', suffix: 'PhD' },
	nickname: 'Tay',
	phones: [
		{ value: '+1 555 555 0100', type: 'mobile', primary: true, e164: '+15555550100' },
		{ value: '555-555-0101', type: 'Cabin' }
	],
	emails: [{ value: 'taylor@example.com', type: 'home' }],
	addresses: [{ formatted: '1 Test St, Springfield, CO 80000', type: 'home' }],
	organizations: [{ name: 'Example Co', title: 'Tester', department: 'QA' }],
	urls: [{ value: 'https://example.com/a,b;c' }],
	labels: ['Climbing', 'Neighbors, old'],
	birthday: { month: 3, day: 4 },
	googleNote: 'Two lines\nand a comma, a semicolon; and a backslash \\ here. ' + 'é🎈'.repeat(60),
	chatIds: [{ channel: 'Instagram', value: 'taylor.ex' }]
};

const apple = [
	'BEGIN:VCARD',
	'VERSION:3.0',
	'UID:abc-123',
	'N:Example;Sam;;;',
	'FN:Sam Example',
	'item1.TEL;type=pref:(555) 555-0102',
	'item1.X-ABLabel:_$!<Other>!$_',
	'TEL;type=HOME;type=VOICE:555-555-0103',
	'item2.EMAIL;type=INTERNET:sam@example.com',
	'item2.X-ABLabel:Boat',
	'ADR;type=HOME:;;2 Test Ave;Boulder;CO;80001;USA',
	'BDAY;X-APPLE-OMIT-YEAR=1604:1604-05-06',
	'PHOTO;ENCODING=b;TYPE=JPEG:aGVsbG8=',
	'X-SOMETHING;FOO="a;b:c":keep me',
	'END:VCARD',
	''
].join('\r\n');

describe('reading and writing cards', () => {
	it('gets back every field it wrote', () => {
		const text = toVcardFile([{ personId: 'p1', fields: full }]);
		expect(text.split('\r\n').every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
		const [contact] = fileContacts(text);
		expect(contact.fields).toEqual(full);
		expect(contact.personId).toBe('p1');
	});

	it('never lets a value start a line of its own', () => {
		for (const brk of ['\r\n', '\n', '\r']) {
			const bad = `x${brk}TEL:+15555550666`;
			const fields: Synced = {
				...emptySynced(),
				name: { given: bad },
				urls: [{ value: `https://example.com/${bad}`, type: bad }],
				googleNote: bad,
				chatIds: [{ channel: 'Signal', value: bad }]
			};
			const text = toVcardFile([{ personId: bad, fields }]);
			expect(text.split(/\r\n|\r|\n/).filter((line) => line.startsWith('TEL'))).toEqual([]);
			expect(fileContacts(text)[0].fields.phones).toEqual([]);
		}
	});

	it('reads what a phone writes', () => {
		const [card] = parseCards(apple);
		expect(readCard(card)).toMatchObject({
			name: { given: 'Sam', family: 'Example' },
			phones: [
				{ value: '(555) 555-0102', type: 'other', primary: true },
				{ value: '555-555-0103', type: 'home' }
			],
			emails: [{ value: 'sam@example.com', type: 'Boat' }],
			addresses: [{ formatted: '2 Test Ave, Boulder, CO 80001, USA', type: 'home' }],
			birthday: { month: 5, day: 6 }
		});
	});

	it('reads an old quoted-printable card', () => {
		const [card] = parseCards(
			[
				'BEGIN:VCARD',
				'VERSION:2.1',
				'N;CHARSET=UTF-8;ENCODING=QUOTED-PRINTABLE:;Ren=C3=A9=',
				'e;;;',
				'TEL;CELL:555-555-0104',
				'END:VCARD'
			].join('\n')
		);
		expect(readCard(card)).toMatchObject({
			name: { given: 'Renée' },
			phones: [{ value: '555-555-0104', type: 'mobile' }]
		});
	});

	it('changes only what it is asked to, keeping what it does not read', () => {
		const [card] = parseCards(apple);
		const fields = { ...emptySynced(), ...readCard(card) };
		expect(parseCards(writeCardText(writeCard(card, fields, [], { personId: 'p' })))[0]).toEqual([
			...card,
			{ name: 'X-YAPIBA-ID', params: [], value: 'p' }
		]);

		const next = writeCardText(
			writeCard(
				card,
				{
					...fields,
					nickname: 'S',
					phones: [fields.phones[0], { value: '555-555-0105', type: 'work' }]
				},
				['nickname', 'phones'],
				{ personId: 'p', mainPhone: '15555550105' }
			)
		);
		for (const kept of ['PHOTO;ENCODING=b', 'X-SOMETHING;FOO="a;b:c":keep me', 'ADR;type=HOME']) {
			expect(next).toContain(kept);
		}
		expect(next).not.toContain('0103');
		expect(readCard(parseCards(next)[0]).phones).toMatchObject([
			{ value: '(555) 555-0102', type: 'other' },
			{ value: '555-555-0105', type: 'work', primary: true }
		]);
	});

	it('drops a custom label with the number it was on', () => {
		const [card] = parseCards(apple);
		const fields = { ...emptySynced(), ...readCard(card), emails: [] };
		const next = writeCardText(writeCard(card, fields, ['emails'], { personId: 'p' }));
		expect(next).not.toContain('Boat');
		expect(next).toContain('_$!<Other>!$_');
	});

	it('gives cards without a UID the same id each time', () => {
		const text = 'BEGIN:VCARD\nFN:Alex\nEND:VCARD\nBEGIN:VCARD\nFN:Alex\nEND:VCARD\n';
		const ids = fileContacts(text).map((c) => c.id);
		expect(new Set(ids).size).toBe(2);
		expect(fileContacts(text).map((c) => c.id)).toEqual(ids);
	});
});

describe('importing a file', () => {
	let db: Db;
	let owners = 0;
	beforeAll(async () => {
		db = await openDb({});
		setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });
	});

	async function setup() {
		const owner = `v${++owners}`;
		await ensureUser(db, { id: owner, name: owner, email: `${owner}@example.com` });
		await save(db, owner, [
			{
				kind: 'person',
				version: 0,
				record: {
					...emptySynced(),
					id: 'mine',
					name: { given: 'Sammy' },
					phones: [{ value: '555-555-0103' }],
					tier: 'Friend',
					about: 'Gym',
					identities: [],
					notes: []
				}
			}
		]);
		const here = async () => (await load(db, owner)).people;
		return { owner, here };
	}

	it('previews first, then only fills gaps, once', async () => {
		const t = await setup();
		expect(await importVcards(db, t.owner, apple, { preview: true })).toMatchObject({
			linked: 1,
			added: 0,
			updatedHere: 1
		});
		expect((await t.here())[0].emails).toEqual([]);

		await importVcards(db, t.owner, apple);
		const [person, ...others] = await t.here();
		expect(others).toEqual([]);
		expect(person).toMatchObject({ name: { given: 'Sammy' }, about: 'Gym', tier: 'Friend' });
		expect(person.phones.map((p) => p.value)).toEqual(['555-555-0103', '(555) 555-0102']);
		expect(person.emails).toHaveLength(1);
		expect(await importVcards(db, t.owner, apple)).toMatchObject({ added: 0, updatedHere: 0 });
	});

	it('asks about a name alone, and does what you say', async () => {
		const t = await setup();
		const file = 'BEGIN:VCARD\nUID:u1\nN:;Sammy;;;\nNOTE:Hi\nTEL:555-555-0199\nEND:VCARD\n';
		const first = await importVcards(db, t.owner, file);
		expect(first).toMatchObject({ added: 0, ask: [{ personId: 'mine' }] });
		const same = fileContacts(file)[0].id;
		expect(first.ask[0].externalId).toBe(same);
		await importVcards(db, t.owner, file, { decisions: { mine: 'new' } });
		expect(await t.here()).toHaveLength(2);
		expect(await importVcards(db, t.owner, file)).toMatchObject({ added: 0, ask: [] });
	});

	it('adds someone once, and exports without Yapiba’s own fields', async () => {
		const t = await setup();
		const file = toVcardFile([{ personId: 'elsewhere', fields: full }]);
		await importVcards(db, t.owner, file);
		await importVcards(db, t.owner, file);
		const people = await t.here();
		expect(people).toHaveLength(2);
		const added = people.find((p) => p.id !== 'mine')!;
		expect(fromPerson(added)).toMatchObject({ nickname: 'Tay', birthday: { month: 3, day: 4 } });

		const out = await exportVcards(db, t.owner);
		expect(fileContacts(out)).toHaveLength(2);
		expect(out).not.toMatch(/Gym|Friend|Dormant/);
		// Our own export comes back to the same people.
		expect(await importVcards(db, t.owner, out)).toMatchObject({ added: 0, updatedHere: 0 });
	});

	it('refuses a file with no contacts in it', async () => {
		const t = await setup();
		expect(() => importVcards(db, t.owner, 'hello')).toThrow(NotAContactFile);
	});
});

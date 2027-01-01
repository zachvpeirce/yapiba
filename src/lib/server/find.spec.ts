/** The search behind every box but the Messages one, on made-up people and tasks. */
import { beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/index.ts';
import { conversation, person, task } from './db/schema.ts';
import { ensureUser } from './records.ts';
import { find } from './search.ts';

const owner = 'me';
let db: Db;

async function contact(id: string, given: string, family = '', more: object = {}) {
	await db.insert(person).values({
		ownerId: owner,
		id,
		data: {
			name: { given, family },
			phones: [],
			emails: [],
			identities: [],
			organizations: [],
			labels: [],
			...more
		}
	});
}

const todo = (id: string, title: string, personId?: string) =>
	db.insert(task).values({ ownerId: owner, id, data: { title, reason: '', personId } });

const people = async (typed: string) =>
	(await find(db, owner, typed, ['people'])).people.map((p) => p.id);
const tasks = async (typed: string) => (await find(db, owner, typed, ['tasks'])).tasks.sort();

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'Me', email: 'me@example.com' });
	await contact('soren', 'Søren', 'Ågren', { phones: [{ value: '(202) 555-0186' }] });
	await contact('john', 'John', 'Okafor', { emails: [{ value: 'jo.work@example.com' }] });
	await contact('jonathan', 'Jonathan', 'Ray');
	await contact('stephen', 'Stephen', 'Bell');
	await contact('wei', '伟', '张');
	await contact('olga', 'Ольга', 'Иванова');
	await contact('joanne', 'Joanne', 'Ng', { about: 'Met at planning week' });
	await todo('t1', 'Ask about the mountains and the stars in outer space');
	await todo('t2', 'Send photos', 'soren');
	await todo('t3', '周末去爬山');
	await db.insert(conversation).values({
		ownerId: owner,
		id: 'g',
		accountId: 'x',
		chatId: '!g',
		channel: 'SMS',
		kind: 'group',
		title: 'Équipe café'
	});
});

describe('finding people', () => {
	it('does without accents, capitals and word order', async () => {
		for (const typed of ['soren', 'SØREN', 'agren soren', 'Soren Agren'])
			expect(await people(typed), typed).toEqual(['soren']);
	});

	it('finds a number however it is typed', async () => {
		for (const typed of ['(202) 555-0186', '202.555.0186', '+1 202 555 0186', '0186'])
			expect(await people(typed), typed).toEqual(['soren']);
	});

	it('finds part of a name, in any script', async () => {
		expect(await people('伟')).toEqual(['wei']);
		expect(await people('张伟')).toEqual([]);
		expect(await people('张')).toEqual(['wei']);
		expect(await people('ольг')).toEqual(['olga']);
		expect(await people('nathan')).toEqual(['jonathan']);
		expect(await people('jo.work@example.com')).toEqual(['john']);
		expect(await people('planning')).toEqual(['joanne']);
	});

	it('forgives a slip or a sound-alike, after closer matches', async () => {
		expect(await people('sorn')).toEqual(['soren']);
		expect(await people('stefan')).toEqual(['stephen']);
		// The start of one name first, then the other a letter off.
		expect((await people('jon')).slice(0, 2)).toEqual(['jonathan', 'john']);
	});

	it('does not guess when someone is called exactly that', async () => {
		expect(await people('john')).toEqual(['john']);
	});

	it('wants every word', async () => {
		expect(await people('soren okafor')).toEqual([]);
	});
});

describe('finding tasks', () => {
	it('takes words in any order and in other forms', async () => {
		for (const typed of ['Space Mountain', 'star', 'star outer'])
			expect(await tasks(typed), typed).toEqual(['t1']);
		expect(await tasks('mountan')).toEqual([]);
		expect(await tasks('爬山')).toEqual(['t3']);
	});

	it('finds them by who they are about, forgivingly', async () => {
		for (const typed of ['soren', 'sorn', 'photos agren'])
			expect(await tasks(typed), typed).toEqual(['t2']);
	});
});

describe('finding groups', () => {
	it('goes by the title', async () => {
		expect((await find(db, owner, 'equipe cafe', ['groups'])).groups).toEqual(['g']);
	});
});

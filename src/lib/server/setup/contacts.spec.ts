import { beforeAll, describe, expect, it } from 'vitest';
import { emptyContact } from '../../contact.ts';
import { openDb, type Db } from '../db/index.ts';
import { googleConnection } from '../db/schema.ts';
import { ensureUser, save } from '../records.ts';
import { step } from './contacts.ts';

let db: Db;

beforeAll(async () => {
	db = await openDb({});
});

async function owner(id: string) {
	await ensureUser(db, { id, name: id, email: `${id}@example.com` });
	return id;
}

describe('the contacts setup step', () => {
	it('is optional, and not done with nobody and no address book', async () => {
		expect(await step(db, await owner('empty'))).toMatchObject({ done: false, optional: true });
	});

	it('is done once someone is in People', async () => {
		const id = await owner('someone');
		const record = {
			...emptyContact(),
			id: 'a',
			name: { given: 'Sam' },
			tier: 'Friend',
			about: '',
			identities: [],
			notes: []
		};
		await save(db, id, [{ kind: 'person', version: 0, record }]);
		expect(await step(db, id)).toMatchObject({ done: true });
	});

	it('is done once Google is syncing, not while it only previews', async () => {
		const id = await owner('google');
		await db.insert(googleConnection).values({ ownerId: id, refreshToken: 'x' });
		expect(await step(db, id)).toMatchObject({ done: false });
		await db.update(googleConnection).set({ enabled: true });
		expect(await step(db, id)).toMatchObject({ done: true });
	});
});

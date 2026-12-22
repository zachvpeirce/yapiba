import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { googleConnection } from '../db/schema.ts';
import { ensureUser } from '../records.ts';
import { seal as sealWith } from '../keys.ts';
import { run, UNREADABLE } from './connection.ts';

let db: Db;
beforeAll(async () => {
	db = await openDb({});
});
afterEach(() => vi.unstubAllEnvs());

const connect = async (owner: string, refreshToken: string) => {
	await ensureUser(db, { id: owner, name: owner, email: `${owner}@example.com` });
	await db.insert(googleConnection).values({ ownerId: owner, refreshToken, enabled: true });
};
const stored = async (owner: string) =>
	(await db.select().from(googleConnection).where(eq(googleConnection.ownerId, owner)))[0];

describe('the Google sign-in after the key changes', () => {
	it('keeps the failure for the Google screen, in plain words, when no key opens it', async () => {
		vi.stubEnv('GOOGLE_CLIENT_ID', 'id');
		vi.stubEnv('GOOGLE_CLIENT_SECRET', 'secret');
		vi.stubEnv('BETTER_AUTH_SECRET', 'A'.repeat(8) + 'Bq7Zk2Lm9XvR4tYp0WnS5uJc3HdE6gFi');
		const sealed = sealWith('google-token', 'refresh', {
			BETTER_AUTH_SECRET: 'another-long-random-looking-secret-9f8e7d6c5b4a'
		});
		await connect('lost', sealed);
		await expect(run(db, true, 'lost')).rejects.toThrow(/can no longer be read/);
		const row = await stored('lost');
		expect(row.lastError).toBe(UNREADABLE);
		expect(row.lastError).toContain('YAP_ENCRYPTION_KEY_PREVIOUS');
		expect(row.refreshToken).toBe(sealed);
	});
});

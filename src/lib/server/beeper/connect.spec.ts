import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { ensureUser } from '../records.ts';
import { connectAddress, tryAddress } from './connect.ts';
import { gvAccount, standin } from './standin.ts';
import { resolveReadToken, resolveSendToken } from './token.ts';

const env = { YAP_ENCRYPTION_KEY: 'fake-encryption-key-alpha-0123456789' };
const server = standin({ accounts: [gvAccount], chats: [], messages: {} }).serve(0, 'made-up');
let db: Db;
let address = '';

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'me', email: 'me@example.com' });
	if (!server.listening) await once(server, 'listening');
	address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
	server.close();
});

it('says what it found without keeping anything', async () => {
	const found = await tryAddress(address, 'made-up', env);
	expect(found.shown).toMatchObject([{ channel: 'Google Voice' }]);
	expect(await resolveReadToken(db, 'me', env)).toBeUndefined();
});

it('keeps nothing when it cannot connect', async () => {
	for (const [at, token, why] of [
		[address, 'wrong', 'token'],
		['http://8.8.8.8', 'made-up', 'BEEPER_URL'],
		['http://127.0.0.1/v1', 'made-up', 'nothing after it'],
		[address, 'two words', 'does not look like'],
		['http://127.0.0.1:1', 'made-up', 'did not answer']
	]) {
		await expect(connectAddress(db, 'me', at, token, env)).rejects.toThrow(why);
	}
	expect(await resolveReadToken(db, 'me', env)).toBeUndefined();
});

it('connects for reading, with sending off', async () => {
	await connectAddress(db, 'me', address, 'made-up', env);
	expect(await resolveReadToken(db, 'me', env)).toMatchObject({ address, own: true });
	expect(await resolveSendToken(db, 'me', env)).toBeUndefined();
});

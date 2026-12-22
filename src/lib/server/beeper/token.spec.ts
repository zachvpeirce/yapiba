import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { beeperConnection } from '../db/schema.ts';
import { ensureUser } from '../records.ts';
import { BeeperError } from './api.ts';
import {
	beeperAddress,
	beeperPort,
	beeperTokenStatus,
	clearBeeperToken,
	resolveReadToken,
	resolveSendToken,
	saveBeeperToken,
	setBeeperSendEnabled
} from './token.ts';

let db: Db;
let n = 0;
let me = '';

const KEY_A = 'fake-encryption-key-alpha-0123456789';
const KEY_B = 'fake-encryption-key-bravo-0123456789';

beforeAll(async () => {
	db = await openDb({});
});

beforeEach(async () => {
	me = `tok-${++n}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

describe('encrypted Beeper token storage and precedence', () => {
	it('stores the token encrypted in the database and never stores plaintext', async () => {
		const env = { YAP_ENCRYPTION_KEY: KEY_A };
		const plain = 'fake-db-access-token-secret-999';
		await saveBeeperToken(db, me, plain, env);

		const [row] = await db.select().from(beeperConnection).where(eq(beeperConnection.ownerId, me));
		expect(row.accessToken).not.toContain(plain);
		expect(row.accessToken.startsWith('v2.')).toBe(true);
		expect(row.sendEnabled).toBe(false);

		const read = await resolveReadToken(db, me, env);
		expect(read).toMatchObject({ token: plain, source: 'db', sendEnabled: false });

		const status = await beeperTokenStatus(db, me, env);
		expect(status).toEqual({ source: 'db', sendEnabled: false, canToggleSend: true });
		expect(JSON.stringify(status)).not.toContain(plain);
	});

	it('reseals the stored token transparently when YAP_ENCRYPTION_KEY rotates', async () => {
		const plain = 'fake-rotated-token-abc';
		await saveBeeperToken(db, me, plain, { YAP_ENCRYPTION_KEY: KEY_A });
		const [before] = await db
			.select()
			.from(beeperConnection)
			.where(eq(beeperConnection.ownerId, me));

		const rotatedEnv = { YAP_ENCRYPTION_KEY: KEY_B, YAP_ENCRYPTION_KEY_PREVIOUS: KEY_A };
		const resolved = await resolveReadToken(db, me, rotatedEnv);
		expect(resolved?.token).toBe(plain);

		const [after] = await db
			.select()
			.from(beeperConnection)
			.where(eq(beeperConnection.ownerId, me));
		expect(after.accessToken).not.toBe(before.accessToken);
		// Opens with ONLY the new key now.
		const final = await resolveReadToken(db, me, { YAP_ENCRYPTION_KEY: KEY_B });
		expect(final?.token).toBe(plain);
	});

	it('throws a safe BeeperError without leaking ciphertext when the encryption key is wrong', async () => {
		const plain = 'fake-locked-token-xyz';
		await saveBeeperToken(db, me, plain, { YAP_ENCRYPTION_KEY: KEY_A });
		const [row] = await db.select().from(beeperConnection).where(eq(beeperConnection.ownerId, me));

		let caught: unknown;
		try {
			await resolveReadToken(db, me, { YAP_ENCRYPTION_KEY: KEY_B });
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(BeeperError);
		const msg = (caught as Error).message;
		expect(msg).not.toContain(plain);
		expect(msg).not.toContain(row.accessToken);
	});

	it('prefers the DB token over BEEPER_TOKEN and BEEPER_SEND_TOKEN, gating send behind UI switch', async () => {
		const dbToken = 'fake-db-winning-token';
		const env = {
			YAP_ENCRYPTION_KEY: KEY_A,
			BEEPER_TOKEN: 'fake-env-read-token',
			BEEPER_SEND_TOKEN: 'fake-env-send-token',
			YAP_ALLOW_SEND: '1'
		};

		// Before DB token exists: env fallback works unchanged.
		expect(await resolveReadToken(db, me, env)).toMatchObject({
			token: 'fake-env-read-token',
			source: 'env',
			port: 23373
		});
		expect(await resolveSendToken(db, me, env)).toMatchObject({
			token: 'fake-env-send-token',
			source: 'env',
			port: 23373
		});

		// Once DB token is saved: DB wins for read, and send is OFF until explicitly enabled.
		await saveBeeperToken(db, me, dbToken, env);
		expect(await resolveReadToken(db, me, env)).toMatchObject({
			token: dbToken,
			source: 'db',
			port: 23374,
			sendEnabled: false
		});
		expect(await resolveSendToken(db, me, env)).toBeUndefined();

		// Turning the explicit sending switch ON uses the same DB token for sending.
		expect(await setBeeperSendEnabled(db, me, true)).toBe(true);
		expect(await resolveSendToken(db, me, env)).toMatchObject({
			token: dbToken,
			source: 'db',
			port: 23374
		});

		// Disconnecting removes the DB token and restores the env fallback.
		await clearBeeperToken(db, me);
		expect(await resolveReadToken(db, me, env)).toMatchObject({
			token: 'fake-env-read-token',
			source: 'env'
		});
	});

	it('keeps sending off for env tokens without YAP_ALLOW_SEND=1 and disables all tokens in practice mode', async () => {
		const envNoSwitch = {
			YAP_ENCRYPTION_KEY: KEY_A,
			BEEPER_TOKEN: 'fake-env-read',
			BEEPER_SEND_TOKEN: 'fake-env-send'
		};
		expect(await resolveSendToken(db, me, envNoSwitch)).toBeUndefined();

		await saveBeeperToken(db, me, 'fake-db-token', envNoSwitch);
		await setBeeperSendEnabled(db, me, true);
		const sampleEnv = { ...envNoSwitch, YAP_SAMPLE: '1' };
		expect(await resolveReadToken(db, me, sampleEnv)).toBeUndefined();
		expect(await resolveSendToken(db, me, sampleEnv)).toBeUndefined();
		expect(await beeperTokenStatus(db, me, sampleEnv)).toEqual({
			source: 'none',
			sendEnabled: false,
			canToggleSend: false
		});
	});

	it('respects explicit BEEPER_PORT everywhere and defaults setup/db to 23374, env to 23373', () => {
		expect(beeperPort('setup', {})).toBe(23374);
		expect(beeperPort('db', {})).toBe(23374);
		expect(beeperPort('env', {})).toBe(23373);
		expect(beeperPort('setup', { BEEPER_PORT: '24000' })).toBe(24000);
		expect(beeperPort('db', { BEEPER_PORT: '24000' })).toBe(24000);
		expect(beeperPort('env', { BEEPER_PORT: '24000' })).toBe(24000);
	});
});

describe('where a connection goes', () => {
	const env = { YAP_ENCRYPTION_KEY: KEY_A, BEEPER_URL: 'http://beeper:23374' };

	it('uses BEEPER_URL for every token without an address of its own', async () => {
		expect(beeperAddress('env', {})).toBe('http://127.0.0.1:23373');
		expect(beeperAddress('setup', env)).toBe('http://beeper:23374');
		expect(() => beeperAddress('env', { BEEPER_URL: 'nope://x' })).toThrow('BEEPER_URL');
		await saveBeeperToken(db, me, 'made-up', env);
		expect(await resolveReadToken(db, me, env)).toMatchObject({
			address: 'http://beeper:23374',
			own: false
		});
	});

	it('keeps a typed address sealed with its token, and turns sending off when it moves', async () => {
		await saveBeeperToken(db, me, 'made-up', env, 'http://10.0.0.2:23373');
		await setBeeperSendEnabled(db, me, true);
		const [row] = await db.select().from(beeperConnection).where(eq(beeperConnection.ownerId, me));
		expect(row.accessToken).not.toContain('10.0.0.2');
		const at = { token: 'made-up', address: 'http://10.0.0.2:23373', own: true };
		expect(await resolveSendToken(db, me, env)).toMatchObject(at);

		// A new token for the same place leaves the switch as it was.
		await saveBeeperToken(db, me, 'renewed', env, 'http://10.0.0.2:23373');
		expect(await resolveSendToken(db, me, env)).toMatchObject({ token: 'renewed' });
		await saveBeeperToken(db, me, 'renewed', env, 'http://10.0.0.3:23373');
		expect(await resolveSendToken(db, me, env)).toBeUndefined();
	});
});

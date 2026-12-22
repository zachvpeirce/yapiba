import { once } from 'node:events';
import { beeperReader } from '../backend/beeper.ts';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { ensureUser } from '../records.ts';
import { beeperApi } from './api.ts';
import { health } from './health.ts';
import {
	interpretSetupState,
	parseVerification,
	beeperSetupClient,
	SETUP_BEARER,
	SetupError
} from './setup.ts';
import { createFakeSetup, standin, type FakeSetup } from './standin.ts';
import {
	resolveReadToken,
	resolveSendToken,
	saveBeeperToken,
	setBeeperSendEnabled
} from './token.ts';

let db: Db;
let n = 0;
let me = '';
const servers: ReturnType<ReturnType<typeof standin>['serve']>[] = [];

const KEY = 'fake-setup-test-encryption-key-012345';

async function startFake(setup: FakeSetup) {
	const fake = standin({
		accounts: [
			{ accountID: 'beeper', network: 'Beeper', status: 'connected' },
			{ accountID: 'wa', network: 'WhatsApp', status: 'connected' },
			{ accountID: 'sig', network: 'Signal', status: 'connecting' },
			{ accountID: 'zu', network: 'Zulip', status: 'connected' }
		],
		chats: [],
		messages: {}
	});
	const server = fake.serve(0, '', undefined, setup);
	servers.push(server);
	await once(server, 'listening');
	const port = (server.address() as AddressInfo).port;
	return { port, server, setup };
}

beforeAll(async () => {
	db = await openDb({});
});

beforeEach(async () => {
	me = `setup-${++n}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

afterEach(() => {
	while (servers.length) {
		const s = servers.pop()!;
		s.closeAllConnections();
		s.close();
	}
});

describe('headless Beeper Server setup flow', () => {
	it('walks needs_login -> awaiting_code -> needs_verification (SAS emoji) -> ready and stores encrypted token', async () => {
		const setup = createFakeSetup({
			state: 'needs_login',
			validCode: '654321',
			issuedToken: 'fake-matrix-token-001',
			requireVerification: true
		});
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		// 1. needs_login
		const s1 = await client.status();
		expect(s1.phase).toBe('needs_login');
		expect(s1.matrixLoggedIn).toBe(false);

		// 2. email + code request
		const started = await client.sendEmailCode('owner@example.com');
		expect(started.request).toBe('fake-req-1');
		expect(setup.calls.map((c) => `${c.method} ${c.path}`)).toContain('POST /v1/app/setup/start');
		expect(setup.calls.map((c) => `${c.method} ${c.path}`)).toContain('POST /v1/app/setup/email');
		expect(setup.calls.every((c) => c.bearer === `Bearer ${SETUP_BEARER}`)).toBe(true);

		const s2 = await client.status(true);
		expect(s2.phase).toBe('awaiting_code');

		// 3. submit code -> access token returned and encrypted in DB
		const { accessToken } = await client.submitCode('654321', started.request);
		expect(accessToken).toBe('fake-matrix-token-001');
		await saveBeeperToken(db, me, accessToken, { YAP_ENCRYPTION_KEY: KEY });

		// Placeholder bearer must NOT work on /v1/accounts.
		await expect(beeperApi(SETUP_BEARER, port).accounts()).rejects.toThrow(/token/i);

		// 4. needs_verification -> SAS emoji flow
		const s3 = await client.status();
		expect(s3.phase).toBe('needs_verification');
		expect(s3.matrixLoggedIn).toBe(true);
		expect(s3.e2eeVerified).toBe(false);
		expect(JSON.stringify(s3)).not.toContain(accessToken);

		const startedVer = await client.startVerification();
		expect(startedVer).toMatchObject({ id: 'ver-1', state: 'requested' });

		setup.remoteAccept('ver-1');
		const afterAccept = await client.listVerifications();
		expect(afterAccept[0]).toMatchObject({ id: 'ver-1', state: 'ready' });

		const sas = await client.startSas('ver-1');
		expect(sas?.state).toBe('comparing');
		expect(sas?.emojis?.length).toBe(7);
		expect(sas?.emojis?.map((e) => e.emoji)).toEqual(setup.sasEmojis.map((e) => e.emoji));
		expect(sas?.emojis?.[0]).toEqual({ emoji: '🐶', description: 'Dog' });

		const done = await client.confirmSas('ver-1');
		expect(done?.state).toBe('done');

		// 5. ready -> connected accounts & dynamic channels (including unknown Zulip)
		const s4 = await client.status();
		expect(s4.phase).toBe('ready');
		expect(s4.e2eeVerified).toBe(true);

		const env = { YAP_ENCRYPTION_KEY: KEY, BEEPER_PORT: String(port) };
		const read = await resolveReadToken(db, me, env);
		expect(read?.token).toBe(accessToken);
		expect(await resolveSendToken(db, me, env)).toBeUndefined();

		const h = await health(db, me, beeperReader(beeperApi(read!.token, read!.port)));
		expect(h.beeper.state).toBe('ok');
		expect(h.channels.map((c) => c.channel)).toEqual(['WhatsApp', 'Signal', 'Zulip']);
		expect(h.accounts.map((a) => ({ channel: a.channel, state: a.state }))).toEqual([
			{ channel: 'WhatsApp', state: 'ok' },
			{ channel: 'Signal', state: 'working' },
			{ channel: 'Zulip', state: 'ok' }
		]);

		// Turning on the explicit sending switch enables sending with the same DB token.
		await setBeeperSendEnabled(db, me, true);
		expect((await resolveSendToken(db, me, env))?.token).toBe(accessToken);
	});

	it('supports incoming verification accept and waiting for remote confirm', async () => {
		const setup = createFakeSetup({
			state: 'needs_verification',
			waitForRemoteConfirm: true
		});
		setup.verifications.push({
			id: 'ver-in',
			state: 'requested',
			otherDeviceName: 'Pretend Desktop'
		});
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		const accepted = await client.acceptVerification('ver-in');
		expect(accepted?.state).toBe('ready');

		const sas = await client.startSas('ver-in');
		expect(sas?.state).toBe('comparing');

		const waiting = await client.confirmSas('ver-in');
		expect(waiting?.state).toBe('confirmed');
		expect((await client.status()).phase).toBe('needs_verification');

		setup.remoteConfirm('ver-in');
		expect((await client.status()).phase).toBe('ready');
	});

	it('completes verification with a recovery code and rejects a wrong recovery code safely', async () => {
		const setup = createFakeSetup({
			state: 'needs_verification',
			validRecoveryKey: 'FAKE-RECOVERY-KEY-777'
		});
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		const badKey = 'WRONG-RECOVERY-KEY-999';
		let err: unknown;
		try {
			await client.submitRecoveryKey(badKey);
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(SetupError);
		expect((err as SetupError).code).toBe('wrong_recovery_key');
		expect((err as SetupError).message).not.toContain(badKey);
		expect((await client.status()).phase).toBe('needs_verification');

		await client.submitRecoveryKey('FAKE-RECOVERY-KEY-777');
		const final = await client.status();
		expect(final.phase).toBe('ready');
		expect(final.e2eeVerified).toBe(true);
	});

	it('handles wrong code without storing a token or leaking the code', async () => {
		const setup = createFakeSetup({ state: 'awaiting_code', validCode: '111222' });
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		let err: unknown;
		try {
			await client.submitCode('999888', 'fake-req-1');
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(SetupError);
		expect((err as SetupError).code).toBe('wrong_code');
		expect((err as SetupError).message).not.toContain('999888');
		expect((err as SetupError).message).not.toContain(setup.issuedToken);
	});

	it('handles expired code cleanly', async () => {
		const setup = createFakeSetup({ state: 'awaiting_code', codeExpired: true });
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		await expect(client.submitCode('123456', 'fake-req-1')).rejects.toMatchObject({
			code: 'expired_code'
		});
	});

	it('handles verification cancelled locally or remotely', async () => {
		const setup = createFakeSetup({ state: 'needs_verification' });
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		const v1 = await client.startVerification();
		await client.cancelVerification(v1!.id);
		const list1 = await client.listVerifications();
		expect(list1).toEqual([]);
		await expect(client.startSas(v1!.id)).rejects.toMatchObject({
			code: 'verification_cancelled'
		});

		const v2 = await client.startVerification();
		setup.remoteCancel(v2!.id, 'User declined');
		const s = await client.status();
		const cancelled = s.verifications.find((item) => item.id === v2!.id);
		expect(cancelled).toMatchObject({ state: 'cancelled', cancelReason: 'User declined' });
		await expect(client.confirmSas(v2!.id)).rejects.toMatchObject({
			code: 'verification_cancelled'
		});
	});

	it('offers no accept on a request made here', async () => {
		const { port } = await startFake(createFakeSetup({ state: 'needs_verification' }));
		const started = await beeperSetupClient(port).startVerification();
		expect(started).toMatchObject({ direction: 'outgoing', actions: ['cancel'] });
		expect(
			parseVerification({ id: 'v', state: 'requested', direction: 'outgoing' })?.actions
		).toEqual(['cancel']);
	});

	it('drops a request Beeper Server still lists after cancelling it', async () => {
		const setup = createFakeSetup({ state: 'needs_verification', staleAfterCancel: true });
		const { port } = await startFake(setup);
		const dropped = new Set<string>();
		const client = () => beeperSetupClient(port, undefined, 2000, dropped);
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});

		await client().startVerification();
		await client().cancelVerification('ver-1');
		expect((await client().status()).verifications).toEqual([]);

		// A second copy of the page, or a restart here: the server has forgotten it.
		const fresh = beeperSetupClient(port);
		expect(await fresh.listVerifications()).toHaveLength(1);
		await expect(fresh.startSas('ver-1')).rejects.toMatchObject({ code: 'verification_gone' });
		expect(await fresh.listVerifications()).toEqual([]);
		await beeperSetupClient(port).cancelVerification('ver-1');

		expect(log).toHaveBeenCalledWith(
			'Beeper setup:',
			'POST',
			'/v1/app/setup/verifications/ver-1/sas/start',
			500
		);
		log.mockRestore();
	});

	it('uses the stored token first once signed in, and the placeholder to sign in', async () => {
		const setup = createFakeSetup({ state: 'needs_verification', requireToken: true });
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port, setup.issuedToken);

		await client.status();
		expect(setup.calls.every((c) => c.bearer === `Bearer ${setup.issuedToken}`)).toBe(true);

		setup.calls.length = 0;
		await client.sendEmailCode('owner@example.com');
		expect(setup.calls.map((c) => c.bearer)).toEqual(Array(2).fill(`Bearer ${SETUP_BEARER}`));
	});

	it('falls back to the placeholder when the stored token is out of date', async () => {
		const { port } = await startFake(createFakeSetup({ state: 'needs_login' }));
		const status = await beeperSetupClient(port, 'old-token').status();
		expect(status.phase).toBe('needs_login');
	});

	it('handles server down cleanly', async () => {
		// Port 1 on loopback refuses connections immediately.
		const client = beeperSetupClient(1, undefined, 2000);
		await expect(client.status()).rejects.toMatchObject({ code: 'down' });
		await expect(client.sendEmailCode('owner@example.com')).rejects.toMatchObject({ code: 'down' });
	});

	it('handles a sign-in response that omits matrix.accessToken', async () => {
		const setup = createFakeSetup({
			state: 'awaiting_code',
			validCode: '123456',
			omitTokenOnResponse: true
		});
		const { port } = await startFake(setup);
		const client = beeperSetupClient(port);

		await expect(client.submitCode('123456', 'fake-req-1')).rejects.toMatchObject({
			code: 'no_token'
		});
	});
});

describe("Beeper Server's own shapes", () => {
	it('reads emojis and numbers sent as strings, inside a session reply', () => {
		expect(
			parseVerification({
				session: { state: 'needs-verification' },
				verification: {
					id: 'v1',
					state: 'sas_ready',
					direction: 'outgoing',
					availableActions: ['sas.confirm', 'cancel', 'something.new'],
					otherDevice: { id: 'D', name: 'Phone' },
					sas: { emojis: '🐶 ☂️ ✂️', decimals: '1234 5678 9012' }
				}
			})
		).toEqual({
			id: 'v1',
			state: 'comparing',
			direction: 'outgoing',
			actions: ['cancel', 'sas.confirm'],
			deviceName: 'Phone',
			emojis: [
				{ emoji: '🐶', description: 'Dog' },
				{ emoji: '☂️', description: 'Umbrella' },
				{ emoji: '✂️', description: 'Scissors' }
			],
			decimals: [1234, 5678, 9012]
		});
	});

	it('reads hyphenated states', () => {
		expect(interpretSetupState({ state: 'needs-login' }).phase).toBe('needs_login');
		expect(
			interpretSetupState({ state: 'needs-verification', matrix: { userID: '@a:b' } }).phase
		).toBe('needs_verification');
	});
});

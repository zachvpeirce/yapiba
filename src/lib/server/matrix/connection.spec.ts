import { eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeBackend } from '../backend/active.ts';
import { chooseSource } from '../backend/choice.ts';
import { saveBeeperToken } from '../beeper/token.ts';
import { openDb, type Db } from '../db/index.ts';
import { conversation, ingestState, matrixConnection as table, outbox } from '../db/schema.ts';
import { ensureUser } from '../records.ts';
import { sourceStatus } from '../source.ts';
import {
	connectMatrix,
	disconnectMatrix,
	matrixConnection,
	removeBridges,
	saveBridges,
	setMatrixSending,
	tryMatrix
} from './connection.ts';
import { matrix } from './index.ts';
import { matrixStandin } from './standin.ts';

let db: Db;
let owner = 0;
let me = '';
let server: Awaited<ReturnType<typeof matrixStandin>>;

beforeAll(async () => {
	db = await openDb({});
});

beforeEach(async () => {
	server = await matrixStandin();
	me = `source-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
	for (const name of [
		'YAP_MATRIX_URL',
		'YAP_MATRIX_TOKEN',
		'YAP_MATRIX_BRIDGES',
		'YAP_SAMPLE',
		'YAP_ALLOW_SEND',
		'YAP_ORIGIN',
		'YAP_LIVE'
	]) {
		vi.stubEnv(name, '');
	}
	vi.stubEnv('YAP_ENCRYPTION_KEY', 'fake-encryption-key-alpha-0123456789');
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await server.close();
});

const connect = () => connectMatrix(db, me, server.url, server.token);
const row = async () => (await db.select().from(table).where(eq(table.ownerId, me)))[0];

describe('a Matrix server connected from Settings', () => {
	it('keeps address and token encrypted, with sending off until switched on', async () => {
		await connect();
		expect((await row()).sealed).not.toContain(server.token);
		expect((await row()).sealed).not.toContain(server.url);
		expect(await matrixConnection(db, me)).toMatchObject({
			via: 'db',
			sendOn: false,
			config: { url: server.url, token: server.token }
		});
		expect(await matrix.sender(db, me)).toBeUndefined();
		// No environment permission is needed for one typed in Settings, as with Beeper.
		expect(await setMatrixSending(db, me, true)).toBe(true);
		expect(await matrix.sender(db, me)).toBeDefined();
		await connect();
		expect(await matrix.sender(db, me)).toBeUndefined();
		await disconnectMatrix(db, me);
		expect(await matrixConnection(db, me)).toBeUndefined();
		expect(await matrix.connected(db, me)).toBe(false);
	});

	it('switches sending off when the environment names another server', async () => {
		vi.stubEnv('YAP_MATRIX_URL', server.url);
		vi.stubEnv('YAP_MATRIX_TOKEN', server.token);
		vi.stubEnv('YAP_ALLOW_SEND', '1');
		await setMatrixSending(db, me, true);
		vi.stubEnv('YAP_MATRIX_URL', 'http://127.0.0.1:1');
		expect(await matrix.sender(db, me)).toBeUndefined();
	});

	it('refuses a wrong token, a public http address and anything but an address', async () => {
		await expect(tryMatrix(server.url, 'wrong')).rejects.toThrow('did not accept the token');
		await expect(tryMatrix('http://8.8.8.8', 'made-up')).rejects.toThrow('Use https');
		await expect(tryMatrix(`${server.url}/path`, 'made-up')).rejects.toThrow('nothing after it');
		await expect(tryMatrix(server.url, 'two words')).rejects.toThrow('token');
		expect(await row()).toBeUndefined();
	});

	it('says so when the stored token cannot be unlocked', async () => {
		await connect();
		vi.stubEnv('YAP_ENCRYPTION_KEY', 'fake-encryption-key-omega-0123456789');
		await expect(matrixConnection(db, me)).rejects.toThrow('unlock');
		expect(await sourceStatus(db, me)).toMatchObject({
			canSend: false,
			matrix: { connected: true, problem: expect.stringContaining('unlock') }
		});
	});
});

describe('a copy of the database somewhere else', () => {
	it('leaves the stored server alone unless told otherwise', async () => {
		await connect();
		await setMatrixSending(db, me, true);
		vi.stubEnv('YAP_ORIGIN', 'https://real.example');
		vi.stubEnv('BETTER_AUTH_URL', 'http://copy.example');

		await expect(matrixConnection(db, me)).rejects.toThrow('YAP_ORIGIN');
		await expect(connect()).rejects.toThrow('YAP_ORIGIN');
		await expect(
			saveBridges(db, me, `whatsapp=${server.url}`, server.provisioningSecret)
		).rejects.toThrow('YAP_ORIGIN');
		await expect(matrix.reader(db, me)).rejects.toThrow('YAP_ORIGIN');
		await expect(matrix.sender(db, me)).rejects.toThrow('YAP_ORIGIN');
		expect(await sourceStatus(db, me)).toMatchObject({
			canSend: false,
			matrix: {
				connected: true,
				via: 'db',
				sendOn: false,
				problem: expect.stringContaining('YAP_ORIGIN')
			}
		});

		vi.stubEnv('YAP_LIVE', '1');
		expect(await matrixConnection(db, me)).toMatchObject({ via: 'db', sendOn: true });
		vi.stubEnv('YAP_LIVE', '');
		vi.stubEnv('BETTER_AUTH_URL', 'https://real.example');
		expect(await matrixConnection(db, me)).toMatchObject({ via: 'db', sendOn: true });
	});
});

describe('bridges typed in Settings', () => {
	const lines = () => `whatsapp=${server.url}`;

	it('are kept sealed once each answers to the secret', async () => {
		await expect(saveBridges(db, me, lines(), server.provisioningSecret)).rejects.toThrow('first');
		await connect();
		await expect(saveBridges(db, me, lines(), 'wrong-secret-0123456789')).rejects.toThrow(
			'No answer from whatsapp'
		);
		await expect(saveBridges(db, me, 'whatsapp', server.provisioningSecret)).rejects.toThrow(
			'name=address'
		);
		await expect(
			saveBridges(db, me, 'whatsapp=http://8.8.8.8:1', server.provisioningSecret)
		).rejects.toThrow('private network');
		expect(await matrixConnection(db, me)).toMatchObject({ bridgesVia: 'none' });

		await saveBridges(db, me, lines(), server.provisioningSecret);
		expect((await row()).sealed).not.toContain(server.provisioningSecret);
		const saved = {
			bridgesVia: 'db',
			config: {
				bridges: [{ network: 'whatsapp', url: server.url }],
				secret: server.provisioningSecret
			}
		};
		expect(await matrixConnection(db, me)).toMatchObject(saved);
		// A new token for the same server keeps them.
		await connect();
		expect(await matrixConnection(db, me)).toMatchObject(saved);
		expect(JSON.stringify(await sourceStatus(db, me))).not.toContain(server.provisioningSecret);

		await removeBridges(db, me);
		expect(await matrixConnection(db, me)).toMatchObject({ via: 'db', bridgesVia: 'none' });
	});

	it('never share a secret with the environment’s', async () => {
		vi.stubEnv('YAP_MATRIX_BRIDGES', 'signal=http://127.0.0.1:1');
		vi.stubEnv('YAP_MATRIX_PROVISIONING_SECRET', 'example-only-environment-value-for-tests');
		await connect();
		expect(await matrixConnection(db, me)).toMatchObject({ bridgesVia: 'env' });
		await saveBridges(db, me, lines(), server.provisioningSecret);
		const found = await matrixConnection(db, me);
		expect(found?.config.bridges).toEqual([{ network: 'whatsapp', url: server.url }]);
		expect(found?.config.secret).toBe(server.provisioningSecret);
	});
});

describe('the one source in use', () => {
	it('drops the other one’s warning when chosen', async () => {
		await db
			.insert(ingestState)
			.values({ ownerId: me, conversationId: '', lastError: 'Beeper is not answering.' });
		await chooseSource(db, me, 'matrix');
		const [state] = await db.select().from(ingestState).where(eq(ingestState.ownerId, me));
		expect(state.lastError).toBeNull();
	});

	it('is the one chosen, connected or not', async () => {
		await saveBeeperToken(db, me, 'made-up');
		await connect();
		expect((await activeBackend(db, me)).id).toBe('matrix');
		await chooseSource(db, me, 'beeper');
		expect((await activeBackend(db, me)).id).toBe('beeper');
		await disconnectMatrix(db, me);
		await chooseSource(db, me, 'matrix');
		expect((await activeBackend(db, me)).id).toBe('matrix');
		expect(await (await activeBackend(db, me)).reader(db, me)).toBeUndefined();
	});

	it('counts what choosing the other one would leave, and never returns a token', async () => {
		await saveBeeperToken(db, me, 'made-up-beeper-token');
		await db.insert(conversation).values({
			ownerId: me,
			id: 'old',
			accountId: 'wa',
			chatId: 'made-up',
			channel: 'WhatsApp',
			kind: 'direct'
		});
		await db.insert(outbox).values({
			ownerId: me,
			id: crypto.randomUUID(),
			conversationId: 'old',
			text: 'Made-up',
			state: 'scheduled',
			createdAt: new Date(),
			updatedAt: new Date()
		});
		const before = await sourceStatus(db, me);
		expect(before).toMatchObject({ source: 'beeper', leaving: { chats: 1, scheduled: 1 } });
		await connect();
		await chooseSource(db, me, 'matrix');
		const after = await sourceStatus(db, me);
		// Going back to Beeper leaves nothing: its chats are its own.
		expect(after).toMatchObject({ source: 'matrix', leaving: { chats: 0, scheduled: 0 } });
		const said = JSON.stringify([before, after]);
		expect(said).not.toContain(server.token);
		expect(said).not.toContain('made-up-beeper-token');
	});
});

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { beeperReader } from '../backend/beeper.ts';
import { openDb, type Db } from '../db/index.ts';
import { ingestState } from '../db/schema.ts';
import { setChannel } from '../channels.ts';
import { ensureUser } from '../records.ts';
import { BeeperError, type BeeperAccount, type BeeperApi } from './api.ts';
import { accountState, health, readProblem } from './health.ts';
import { standin } from './standin.ts';

let db: Db;
let owner = 0;
let me = '';

beforeAll(async () => {
	db = await openDb({});
});
beforeEach(async () => {
	me = `health-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

const account = (network: string, status?: string, id = network): BeeperAccount => ({
	accountID: id,
	network,
	status
});
const api = (...accounts: BeeperAccount[]) => standin({ accounts, chats: [], messages: {} }).api;
const failing = (error: unknown) =>
	({
		accounts: async () => {
			throw error;
		}
	}) as unknown as BeeperApi;
const stateOf = async (channel: string, beeper: BeeperApi | undefined) =>
	(await health(db, me, beeper && beeperReader(beeper))).channels.find(
		(c) => c.channel === channel
	);

describe('how an account is doing', () => {
	it('reads Beeper’s words, and asks for attention on any it does not know', () => {
		expect(accountState('connected')).toBe('ok');
		expect(accountState('Connecting')).toBe('working');
		expect(accountState('backfilling')).toBe('working');
		expect(accountState('logged_out')).toBe('attention');
		expect(accountState('something new')).toBe('attention');
		expect(accountState(undefined)).toBe('attention');
	});
});

describe('channel health', () => {
	it('builds channel rows dynamically from server accounts, including unknown networks', async () => {
		const beeper = api(
			account('Beeper', 'connected'),
			account('WhatsApp', 'connected'),
			account('Telegram', 'backfilling'),
			account('Instagram', 'bad_credentials'),
			account('Zulip', 'connected')
		);
		const result = await health(db, me, beeperReader(beeper));
		expect(result.beeper.state).toBe('ok');
		const by = Object.fromEntries(result.channels.map((c) => [c.channel, c.state]));
		expect(by).toEqual({
			WhatsApp: 'ok',
			Telegram: 'working',
			Instagram: 'attention',
			Zulip: 'ok'
		});
		expect(result.accounts.map((a) => a.channel)).toEqual([
			'WhatsApp',
			'Telegram',
			'Instagram',
			'Zulip'
		]);
		expect((await stateOf('Instagram', beeper))!.text).toContain('sign in');
	});

	it('shows the worst of several accounts on one channel', async () => {
		const beeper = api(
			account('WhatsApp', 'connected', 'one'),
			account('WhatsApp', 'logged_out', 'two')
		);
		expect((await stateOf('WhatsApp', beeper))!.state).toBe('attention');
	});

	it('shows a paused channel as paused, whatever Beeper says', async () => {
		await setChannel(db, me, 'WhatsApp', false);
		expect((await stateOf('WhatsApp', api(account('WhatsApp', 'logged_out'))))!.state).toBe(
			'paused'
		);
	});

	it('says when the token no longer works, or Beeper is not there, in its own words', async () => {
		const token = await health(db, me, beeperReader(failing(new BeeperError('x', true, 'token'))));
		expect(token.beeper).toMatchObject({
			state: 'token',
			text: expect.stringContaining('sign in')
		});
		const down = await health(db, me, beeperReader(failing(new BeeperError('x', true, 'down'))));
		expect(down.beeper.state).toBe('down');
		const odd = await health(db, me, beeperReader(failing(new Error('a name or message text'))));
		expect(odd.beeper.state).toBe('trouble');
		expect(JSON.stringify([token, down, odd])).not.toContain('a name or message text');
		// Nothing is known of each channel then.
		expect(token.channels.every((c) => c.state === 'unknown')).toBe(true);
	});

	it('says so plainly when there is no Beeper token', async () => {
		expect((await health(db, me, undefined)).beeper.state).toBe('off');
	});

	it('carries the last problem from reading, and when it last worked', async () => {
		expect(await readProblem(db, me)).toEqual({ problem: undefined, lastReadAt: undefined });
		const at = new Date('2026-12-14T10:00:00Z');
		await db.insert(ingestState).values({
			ownerId: me,
			conversationId: '',
			lastError: 'Beeper did not answer.',
			lastSuccessAt: at
		});
		expect(await readProblem(db, me)).toEqual({
			problem: 'Beeper did not answer.',
			lastReadAt: at
		});
		expect((await health(db, me, undefined)).lastReadAt).toEqual(at);
	});
});

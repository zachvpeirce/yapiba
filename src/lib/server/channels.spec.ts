import { once } from 'node:events';
import { beeperReader } from './backend/beeper.ts';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ingest, ingestChats, type Known } from './beeper/ingest.ts';
import { beeperSender } from './beeper/send.ts';
import { gvAccount, gvChat, history, settle, standin, type Sending } from './beeper/standin.ts';
import { channelOn, channelStates, pausedChannels, setChannel } from './channels.ts';
import { openDb, type Db } from './db/index.ts';
import { beeperConnection, conversation, outbox, task } from './db/schema.ts';
import {
	outgoing,
	reactTo,
	Refused,
	runDue,
	scheduleMessage,
	sendMessage,
	sendWaiting,
	type TheirLatest
} from './outbox.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const PICKED = new Date('2026-12-08T20:00:00Z');
const DUE = new Date(PICKED.getTime() + 4 * 60_000);
const quiet: TheirLatest = async () => undefined;

const pretend: Sending = { token: 'made-up-send-token', sent: [] };
const server = standin({ accounts: [], chats: [], messages: {} }).serve(0, 'read', pretend);
let db: Db;
let port = 0;
let owner = 0;
let me = '';
const beeper = () => beeperSender(pretend.token, port);

beforeAll(async () => {
	db = await openDb({});
	if (!server.listening) await once(server, 'listening');
	port = (server.address() as AddressInfo).port;
});
afterAll(() => {
	server.close();
});

beforeEach(async () => {
	pretend.sent = [];
	me = `channels-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

describe('the switch', () => {
	it('builds channel states dynamically from connected accounts and pauses any channel', async () => {
		await db.insert(beeperConnection).values({
			ownerId: me,
			accessToken: 'sealed-placeholder',
			sendEnabled: false,
			accounts: [
				{ accountId: 'wa', network: 'WhatsApp', channel: 'WhatsApp', status: 'connected' },
				{ accountId: 'tg', network: 'Telegram', channel: 'Telegram', status: 'connected' },
				{ accountId: 'zu', network: 'Zulip', channel: 'Zulip', status: 'connected' }
			]
		});
		expect(await channelStates(db, me)).toEqual([
			{ channel: 'WhatsApp', on: true },
			{ channel: 'Telegram', on: true },
			{ channel: 'Zulip', on: true }
		]);
		await setChannel(db, me, 'Telegram', false);
		await setChannel(db, me, 'Zulip', false);
		expect(await pausedChannels(db, me)).toEqual(new Set(['Telegram', 'Zulip']));
		expect(await channelStates(db, me)).toEqual([
			{ channel: 'WhatsApp', on: true },
			{ channel: 'Telegram', on: false },
			{ channel: 'Zulip', on: false }
		]);
		await setChannel(db, me, 'Telegram', true);
		expect(await pausedChannels(db, me)).toEqual(new Set(['Zulip']));
	});

	it('belongs to one person, and leaves other channels alone', async () => {
		await setChannel(db, me, 'WhatsApp', false);
		expect(await channelOn(db, me, 'WhatsApp')).toBe(false);
		expect(await channelOn(db, me, 'Instagram')).toBe(true);
		expect(await channelOn(db, 'someone-else', 'WhatsApp')).toBe(true);
	});

	it('treats any channel with no paused row as on', async () => {
		expect(await channelOn(db, me, 'SMS')).toBe(true);
		expect(await channelOn(db, me, 'UnknownNet')).toBe(true);
	});
});

describe('sending on a channel that is off', () => {
	beforeEach(async () => {
		await db.insert(conversation).values({
			ownerId: me,
			id: 'chat',
			accountId: 'wa',
			chatId: '!real:pretend',
			channel: 'WhatsApp',
			kind: 'direct',
			theirLastAt: new Date('2026-12-08T17:00:00Z')
		});
	});
	const text = { id: 'one', conversationId: 'chat', text: 'On my way' };
	const rows = () => db.select().from(outbox).where(eq(outbox.ownerId, me));

	it('is refused before anything is written or sent, and works again once it is on', async () => {
		await setChannel(db, me, 'WhatsApp', false);
		await expect(sendMessage(db, me, text, beeper(), NOW)).rejects.toThrow(Refused);
		await expect(sendMessage(db, me, text, beeper(), NOW)).rejects.toThrow('paused');
		expect(await rows()).toHaveLength(0);
		expect(pretend.sent).toHaveLength(0);

		await setChannel(db, me, 'WhatsApp', true);
		await sendMessage(db, me, text, beeper(), NOW);
		expect(pretend.sent).toHaveLength(1);
	});

	it('refuses to schedule, and to react', async () => {
		await setChannel(db, me, 'WhatsApp', false);
		await expect(scheduleMessage(db, me, { ...text, at: PICKED }, NOW)).rejects.toThrow('paused');
		await expect(
			reactTo(
				db,
				me,
				{ conversationId: 'chat', messageId: 'm', key: '👍', on: true },
				beeper(),
				NOW
			)
		).rejects.toThrow('paused');
		expect(await rows()).toHaveLength(0);
	});

	it('holds what was already scheduled, with a task, and sends it only when you say', async () => {
		await scheduleMessage(db, me, { ...text, at: PICKED }, NOW);
		await setChannel(db, me, 'WhatsApp', false);
		await runDue(db, me, beeper(), quiet, DUE);
		expect(pretend.sent).toHaveLength(0);
		const [held] = await outgoing(db, me, ['chat'], DUE);
		expect(held).toMatchObject({ state: 'held', problem: expect.stringContaining('paused') });
		const tasks = await db.select().from(task).where(eq(task.ownerId, me));
		expect(tasks).toHaveLength(1);

		// Still off: your tap on "Send now" is refused too.
		await expect(sendWaiting(db, me, 'one', beeper(), DUE)).rejects.toThrow('paused');
		expect(pretend.sent).toHaveLength(0);

		await setChannel(db, me, 'WhatsApp', true);
		await sendWaiting(db, me, 'one', beeper(), DUE);
		expect(pretend.sent).toHaveLength(1);
	});

	it('does not stop another channel', async () => {
		await setChannel(db, me, 'Telegram', false);
		await sendMessage(db, me, text, beeper(), NOW);
		expect(pretend.sent).toHaveLength(1);
	});
});

describe('reading a channel that is off', () => {
	const alex = gvChat('15555550101', 'Alex R');
	const wa = {
		id: '!wa-chat:pretend',
		accountID: 'wa',
		type: 'single' as const,
		title: 'Sam',
		participants: {
			items: [
				{ id: '@me:pretend', isSelf: true },
				{ id: '@whatsapp_15555550102:pretend', fullName: 'Sam' }
			]
		}
	};
	const world = () =>
		settle({
			accounts: [gvAccount, { accountID: 'wa', network: 'WhatsApp' }],
			chats: structuredClone([alex, wa]),
			messages: {
				[alex.id]: history(alex, 3, new Date('2026-12-07T10:00:00Z')),
				[wa.id]: history(wa as never, 3, new Date('2026-12-07T10:00:00Z'))
			}
		});
	const channelsStored = async () =>
		(await db.select().from(conversation).where(eq(conversation.ownerId, me)))
			.map((c) => c.channel)
			.sort();
	const run = (known?: Known) =>
		ingest(db, me, beeperReader(standin(world()).api), { now: () => NOW, pause: 0, known });

	it('skips it, keeps reading the others, and catches up when it is turned on', async () => {
		await setChannel(db, me, 'WhatsApp', false);
		await run();
		expect(await channelsStored()).toEqual(['Google Voice']);

		await setChannel(db, me, 'WhatsApp', true);
		await run();
		expect(await channelsStored()).toEqual(['Google Voice', 'WhatsApp']);
	});

	it('ignores a change Beeper reports in it', async () => {
		const known: Known = {};
		await run(known);
		const before = await db
			.select()
			.from(conversation)
			.where(and(eq(conversation.ownerId, me), eq(conversation.channel, 'WhatsApp')));
		expect(before).toHaveLength(1);

		await setChannel(db, me, 'WhatsApp', false);
		const report = await ingestChats(db, me, beeperReader(standin(world()).api), [wa.id], known, {
			now: () => NOW
		});
		expect(report).toMatchObject({ chats: 0, read: 0 });
	});
});

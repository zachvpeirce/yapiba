import { and, eq } from 'drizzle-orm';
import { beeperReader } from '../backend/beeper.ts';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { channelIdentity, conversation, message } from '../db/schema.ts';
import { watch } from '../feed.ts';
import { ensureUser } from '../records.ts';
import { startIngest, stopIngest } from './connection.ts';
import { ingest, ingestChats, type Known } from './ingest.ts';
import { listen } from './live.ts';
import { gvAccount, gvChat, history, settle, standin, type Pretend } from './standin.ts';

let db: Db;
const ME = 'local-owner';

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: ME, name: 'Local', email: 'owner@localhost' });
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	stopIngest();
	vi.unstubAllEnvs();
});

const pretendWith = (number: string, count = 2): Pretend => {
	const chat = gvChat(number, 'Pretend Person');
	return settle({
		accounts: [gvAccount],
		chats: [chat],
		messages: { [chat.id]: history(chat, count, new Date(Date.now() - 60_000)) }
	});
};

function say(data: Pretend, chatId: string, id: string, text: string) {
	data.messages[chatId].push({
		id,
		sortKey: `9${id}`,
		senderID: data.chats[0].participants!.items![1].id,
		timestamp: new Date().toISOString(),
		type: 'TEXT',
		text
	});
	settle(data);
}

const stored = async (id: string) =>
	(
		await db
			.select()
			.from(message)
			.where(and(eq(message.ownerId, ME), eq(message.id, id)))
	)[0]?.text;

async function serving(data: Pretend) {
	const beeper = standin(data);
	const server = beeper.serve(0, 'made-up-token');
	await once(server, 'listening');
	const port = (server.address() as AddressInfo).port;
	const stop = () => {
		beeper.hangUp();
		server.closeAllConnections();
		server.close();
	};
	return { beeper, port, stop };
}

it('says which chat changed, and listens again after being cut off', async () => {
	const { beeper, port, stop } = await serving(pretendWith('15555550201'));
	const changed: string[] = [];
	let connections = 0;
	const live = listen(
		'made-up-token',
		{ changed: (id) => changed.push(id), connected: () => connections++ },
		{ port, firstWait: 10 }
	);
	await vi.waitFor(() => expect(connections).toBe(1));
	beeper.emit('message.upserted', 'one');
	beeper.emit('chat.deleted', 'gone');
	beeper.emit('something.new', 'other');
	beeper.emit('chat.upserted', 'two');
	await vi.waitFor(() => expect(changed).toEqual(['one', 'two']));

	beeper.hangUp();
	await vi.waitFor(() => expect(connections).toBe(2));
	beeper.emit('message.deleted', 'three');
	await vi.waitFor(() => expect(changed).toEqual(['one', 'two', 'three']));
	live.close();
	stop();
});

it('never listens with a token Beeper refuses', async () => {
	const { port, stop } = await serving(pretendWith('15555550202'));
	const connected = vi.fn();
	const live = listen('wrong', { changed: () => {}, connected }, { port, firstWait: 10 });
	await new Promise((done) => setTimeout(done, 100));
	expect(connected).not.toHaveBeenCalled();
	live.close();
	stop();
});

it('says why it cannot listen, without the token, and listens once it can', async () => {
	const data = pretendWith('15555550207');
	const first = await serving(data);
	const { port } = first;
	first.stop();
	const reasons: string[] = [];
	let connections = 0;
	const live = listen(
		'made-up-token',
		{
			changed: () => {},
			connected: () => connections++,
			failed: (reason) => reasons.push(reason)
		},
		{ port, firstWait: 10 }
	);
	await vi.waitFor(() => expect(reasons.length).toBeGreaterThan(1));
	expect(reasons.join(' ')).not.toContain('made-up-token');

	const server = standin(data).serve(port, 'made-up-token');
	await once(server, 'listening');
	await vi.waitFor(() => expect(connections).toBe(1), { timeout: 3000 });
	live.close();
	server.closeAllConnections();
	server.close();
});

it('reads one chat without going through all of them', async () => {
	const data = pretendWith('15555550203');
	const beeper = standin(data);
	const known: Known = {};
	const chatId = data.chats[0].id;
	// Nothing is known until a full run has been.
	expect((await ingestChats(db, ME, beeperReader(beeper.api), [chatId], known)).chats).toBe(0);
	expect(beeper.asked).toEqual([]);

	await ingest(db, ME, beeperReader(beeper.api), { known, pause: 0 });
	say(data, chatId, 'new-one', 'Hello again');
	beeper.asked.length = 0;
	const report = await ingestChats(
		db,
		ME,
		beeperReader(beeper.api),
		[chatId, 'no-such-chat'],
		known
	);
	expect(report).toMatchObject({ chats: 1, read: 1, failed: 1 });
	expect(beeper.asked).toEqual([`chat ${chatId}`, `messages ${chatId} `, 'chat no-such-chat']);
	expect(await stored('new-one')).toBe('Hello again');
	const [row] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, ME), eq(conversation.chatId, chatId)));
	expect(row.lastText).toBe('Hello again');
});

it('knows a WhatsApp sender by number when reading one chat', async () => {
	const chat = gvChat('0', 'Wa Person', { id: '!wa:pretend', accountID: 'wa' });
	chat.participants!.items![1] = { id: 'wa-sender', fullName: 'Wa Person' };
	const data = settle({
		accounts: [{ accountID: 'wa', network: 'WhatsApp' }],
		chats: [chat],
		messages: { [chat.id]: history(chat, 1, new Date()) },
		contacts: { wa: [{ id: 'wa-sender', phoneNumber: '+15555550204' }] }
	});
	const beeper = standin(data);
	const known: Known = {};
	await ingest(db, ME, beeperReader(beeper.api), { known, pause: 0 });
	await ingestChats(db, ME, beeperReader(beeper.api), [chat.id], known);
	const identities = await db
		.select()
		.from(channelIdentity)
		.where(and(eq(channelIdentity.ownerId, ME), eq(channelIdentity.channel, 'WhatsApp')));
	expect(identities.map((i) => i.normalised)).toEqual(['+15555550204']);
});

it('stores a message as soon as Beeper reports it, and tells open screens', async () => {
	const data = pretendWith('15555550205');
	const chatId = data.chats[0].id;
	const { beeper, port, stop } = await serving(data);
	vi.stubEnv('OIDC_ISSUER', '');
	vi.stubEnv('YAP_SAMPLE', '');
	vi.stubEnv('BEEPER_TOKEN', 'made-up-token');
	vi.stubEnv('BEEPER_PORT', String(port));
	const told = vi.fn();
	const unwatch = watch({ changed: told, end: () => {} });

	startIngest(async () => db, true, { firstAfter: 0, gather: 10 });
	await vi.waitFor(() => expect(told).toHaveBeenCalled(), { timeout: 5000 });
	await vi.waitFor(() => expect(beeper.asked).toContain('subscribe'));
	told.mockClear();
	beeper.asked.length = 0;

	say(data, chatId, 'pushed', 'Just now');
	beeper.emit('message.upserted', chatId);
	beeper.emit('chat.upserted', chatId);
	await vi.waitFor(async () => expect(await stored('pushed')).toBe('Just now'), { timeout: 5000 });
	await vi.waitFor(() => expect(told).toHaveBeenCalled());
	// Only that chat: no chat list, and the two events made one read.
	expect(beeper.asked).toEqual([`chat ${chatId}`, `messages ${chatId} `]);
	unwatch();
	stop();
});

it('keeps trying to listen when the database is not there at start', async () => {
	const { beeper, port, stop } = await serving(pretendWith('15555550206'));
	vi.stubEnv('OIDC_ISSUER', '');
	vi.stubEnv('YAP_SAMPLE', '');
	vi.stubEnv('BEEPER_TOKEN', 'made-up-token');
	vi.stubEnv('BEEPER_PORT', String(port));
	let asked = 0;
	const shuttingDown = async () => {
		if (asked++ < 2) throw new Error('the database system is shutting down');
		return db;
	};

	startIngest(shuttingDown, true, { firstAfter: 60_000, gather: 10, retryFirst: 10 });
	await vi.waitFor(() => expect(beeper.asked).toContain('subscribe'), { timeout: 3000 });
	stop();
});

import { readdirSync, readFileSync } from 'node:fs';
import { and, eq } from 'drizzle-orm';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeBackend } from '../backend/active.ts';
import { ingest, ingestChats, type Known } from '../beeper/ingest.ts';
import { openDb, type Db } from '../db/index.ts';
import { channelIdentity, conversation, message } from '../db/schema.ts';
import { outgoing, refresh, sendMessage } from '../outbox.ts';
import { ensureUser } from '../records.ts';
import { matrixConfig } from './config.ts';
import { setMatrixSending } from './connection.ts';
import { matrix } from './index.ts';
import { bridgeState, matrixReader } from './reader.ts';
import { matrixSender } from './send.ts';
import { BOT, event, ghost, matrixStandin, ME, text } from './standin.ts';

const NOW = new Date('2026-12-07T18:00:00Z');
const ALEX = '15555550101';

let db: Db;
let owner = 0;
let me = '';
let server: Awaited<ReturnType<typeof matrixStandin>>;

beforeAll(async () => {
	db = await openDb({});
});

beforeEach(async () => {
	server = await matrixStandin();
	me = `matrix-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

afterEach(async () => {
	vi.unstubAllEnvs();
	await server.close();
});

const config = () => ({
	url: server.url,
	token: server.token,
	bridges: [{ network: 'whatsapp', url: server.url }],
	secret: server.provisioningSecret
});
const read = (known?: Known) =>
	ingest(db, me, matrixReader(config()), { now: () => NOW, pause: 0, known });

const alexRoom = () => server.pretend.rooms[0];
const chatRow = async (chatId = alexRoom().id) =>
	(
		await db
			.select()
			.from(conversation)
			.where(and(eq(conversation.ownerId, me), eq(conversation.chatId, chatId)))
	)[0];
const stored = async () => {
	const { id } = await chatRow();
	const rows = await db
		.select()
		.from(message)
		.where(and(eq(message.ownerId, me), eq(message.conversationId, id)));
	return rows.sort((a, b) => a.at.getTime() - b.at.getTime());
};
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

describe('reading from Matrix', () => {
	it('stores chats once, with names and numbers, using only GET', async () => {
		await read();
		await read();
		const chat = await chatRow();
		expect(chat).toMatchObject({
			accountId: 'matrix:whatsapp',
			channel: 'WhatsApp',
			kind: 'direct',
			title: 'Alex R',
			unreadCount: 1
		});
		expect((await chatRow(server.pretend.rooms[1].id)).kind).toBe('group');
		expect((await stored()).map((m) => [m.fromMe, m.text])).toEqual([
			[true, 'Made-up message 1'],
			[false, 'Made-up message 2']
		]);
		const people = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, me));
		expect(people.map((p) => p.normalised).sort()).toEqual([`+${ALEX}`, '+15555550102']);
		expect(server.asked.filter((line) => !line.startsWith('GET '))).toEqual([]);
	});

	it('never takes a hidden id for a phone number', async () => {
		server.pretend.profiles = {};
		alexRoom().state.find((e) => e.state_key === ghost(ALEX))!.state_key =
			'@whatsapp_lid-123456789012:pretend.localhost';
		await read();
		const people = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, me));
		expect(people.map((p) => p.normalised).filter((n) => n.startsWith('+'))).toEqual([]);
	});

	it('follows edits, reactions and deletions of older messages', async () => {
		await read();
		const [first, second] = alexRoom().timeline;
		server.arrive(
			alexRoom().id,
			event(
				'm.room.message',
				ME,
				{
					msgtype: 'm.text',
					body: '* Changed',
					'm.new_content': { msgtype: 'm.text', body: 'Changed' },
					'm.relates_to': { rel_type: 'm.replace', event_id: first.event_id }
				},
				minutes(1)
			)
		);
		server.arrive(
			alexRoom().id,
			event(
				'm.reaction',
				ME,
				{ 'm.relates_to': { rel_type: 'm.annotation', event_id: second.event_id, key: '👍' } },
				minutes(2)
			)
		);
		await read();
		expect((await stored()).map((m) => [m.text, m.edited, m.myReactions])).toEqual([
			['Changed', true, []],
			['Made-up message 2', false, ['👍']]
		]);

		second.content = {};
		second.unsigned = { redacted_because: {} };
		server.arrive(
			alexRoom().id,
			event('m.room.redaction', ghost(ALEX), {}, minutes(3), { redacts: second.event_id })
		);
		await read();
		// The words kept stay, marked as deleted.
		expect((await stored())[1]).toMatchObject({ text: 'Made-up message 2', deleted: true });
	});

	it('keeps a page unbroken when something old is reacted to', async () => {
		const old = alexRoom().timeline[0];
		const later = Array.from({ length: 120 }, (_, i) =>
			text(ghost(ALEX), `Made-up later ${i}`, minutes(i + 1))
		);
		alexRoom().timeline.push(...later);
		alexRoom().timeline.push(
			event(
				'm.reaction',
				ME,
				{ 'm.relates_to': { rel_type: 'm.annotation', event_id: old.event_id, key: '👍' } },
				minutes(200)
			)
		);
		const page = await matrixReader(config()).messages(alexRoom().id);
		// Everything from the newest back to the one reacted to, with none missed between.
		expect(page.messages).toHaveLength(122);
		expect(page.messages.at(-1)).toMatchObject({ id: old.event_id, reactions: [{ key: '👍' }] });
		expect(page.more).toBe(false);
	});

	it('counts unread from your receipt and your own messages, not the server', async () => {
		alexRoom().unread = 655;
		const reader = () => matrixReader(config()).chat(alexRoom().id);
		// One of theirs since you last wrote.
		expect((await reader()).unreadCount).toBe(1);
		alexRoom().readUpTo = alexRoom().timeline[1].event_id;
		expect((await reader()).unreadCount).toBe(0);
		alexRoom().markedUnread = true;
		expect((await reader()).unreadCount).toBe(1);
	});

	it('leaves out the bridge’s chatter and keeps notices that stand for a message', async () => {
		const notice = (body: string, n: number) =>
			event('m.room.message', ghost(ALEX), { msgtype: 'm.notice', body }, minutes(n));
		alexRoom().timeline.push(
			notice('Turned off disappearing messages', 1),
			notice('Unknown message type, please view it on the WhatsApp app', 2)
		);
		await read();
		expect((await stored()).map((m) => m.text).slice(2)).toEqual([
			'Unknown message type, please view it on the WhatsApp app'
		]);
	});

	it('reads a picture, with its caption, and hands over the file', async () => {
		server.pretend.media['pretend.localhost/pic'] = {
			type: 'image/png',
			data: new Uint8Array([1, 2, 3])
		};
		alexRoom().timeline.push(
			event(
				'm.room.message',
				ghost(ALEX),
				{
					msgtype: 'm.image',
					body: 'Look',
					filename: 'made-up.png',
					url: 'mxc://pretend.localhost/pic',
					info: { mimetype: 'image/png', size: 3 }
				},
				minutes(1)
			)
		);
		await read();
		const picture = (await stored()).at(-1)!;
		expect(picture.text).toBe('Look');
		expect(picture.attachments).toMatchObject([{ type: 'img', name: 'made-up.png', bytes: 3 }]);
		const file = await matrixReader(config()).file('mxc://pretend.localhost/pic');
		expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
		await expect(matrixReader(config()).file('mxc://pretend.localhost/../x')).rejects.toThrow();
	});

	it('reads just the chat that changed', async () => {
		const known: Known = {};
		await read(known);
		server.arrive(alexRoom().id, text(ghost(ALEX), 'Made-up news', minutes(1)));
		const report = await ingestChats(db, me, matrixReader(config()), [alexRoom().id], known);
		expect(report).toMatchObject({ chats: 1, failed: 0 });
		expect((await stored()).at(-1)!.text).toBe('Made-up news');
	});

	it('notes which rooms take a voice message, from what the bridge says', async () => {
		const known: Known = {};
		await read(known);
		expect((await chatRow()).voiceSeconds).toBeNull();
		alexRoom().state.push(
			event(
				'com.beeper.room_features',
				BOT,
				{
					file: {
						'org.matrix.msc3245.voice': {
							mime_types: { 'audio/ogg; codecs=opus': 2 },
							max_duration: 60
						}
					}
				},
				new Date(0),
				{ state_key: BOT }
			)
		);
		await read(known);
		expect((await chatRow()).voiceSeconds).toBe(60);
	});

	it('hears which chat changed, showing you as offline', async () => {
		const changed = vi.fn();
		let connected = false;
		const live = matrixReader(config()).live({ changed, connected: () => (connected = true) });
		await vi.waitFor(() => expect(connected).toBe(true));
		server.arrive(alexRoom().id, text(ghost(ALEX), 'Made-up news', minutes(1)));
		await vi.waitFor(() => expect(changed).toHaveBeenCalledWith(alexRoom().id));
		live.close();
	});

	it('says how each bridge is doing, in our own words', async () => {
		const health = () => matrixReader(config()).health();
		expect(await health()).toMatchObject({
			state: 'ok',
			accounts: [{ channel: 'WhatsApp', state: 'ok' }]
		});
		server.behaviour.bridgeState = 'BAD_CREDENTIALS';
		expect((await health()).accounts[0].state).toBe('attention');
		expect(bridgeState('BACKFILLING')).toBe('working');
		server.behaviour.expired = true;
		expect((await health()).state).toBe('token');
		await server.close();
		expect((await health()).state).toBe('down');
	});
});

describe('sending through Matrix', () => {
	const sender = () => matrixSender(config());
	const send = async (id = 'one') => {
		const chat = await chatRow();
		return sendMessage(db, me, { id, conversationId: chat.id, text: 'On my way' }, sender(), NOW);
	};
	const shown = async () => outgoing(db, me, [(await chatRow()).id], NOW);

	beforeEach(async () => {
		await read();
	});

	it('hands a message over once, and says sent only when the bridge does', async () => {
		await Promise.all([send(), send()]);
		await send();
		expect(server.sent).toEqual([
			{
				roomId: alexRoom().id,
				type: 'm.room.message',
				content: { msgtype: 'm.text', body: 'On my way' }
			}
		]);
		await refresh(db, me, sender(), minutes(0.5));
		expect(await shown()).toMatchObject([{ state: 'sending' }]);
		server.report(alexRoom().id, alexRoom().timeline.at(-1)!.event_id, 'SUCCESS');
		await refresh(db, me, sender(), minutes(1));
		expect(await shown()).toMatchObject([{ state: 'sent' }]);
	});

	it('never sends again what may have gone', async () => {
		server.behaviour.dropSend = true;
		expect(await send()).toMatchObject({ state: 'unknown' });
		server.behaviour.dropSend = false;
		await send();
		await refresh(db, me, sender(), minutes(5));
		expect(server.sent).toHaveLength(1);
	});

	it('knows when it certainly did not go', async () => {
		server.behaviour.expired = true;
		expect(await send()).toMatchObject({ state: 'failed' });
		expect(server.sent).toEqual([]);
	});

	it('sends a file with its words, and reacts once', async () => {
		const uploadID = await sender().upload({
			name: 'made-up.png',
			mimeType: 'image/png',
			data: new Uint8Array([1])
		});
		const file = { uploadID, fileName: 'made-up.png', mimeType: 'image/png' };
		await sender().send(alexRoom().id, 'Look', file, undefined, 'two');
		expect(server.sent[0].content).toMatchObject({
			msgtype: 'm.image',
			body: 'Look',
			filename: 'made-up.png',
			url: uploadID
		});
		const target = alexRoom().timeline[0].event_id;
		await sender().react(alexRoom().id, target, '👍', true);
		await sender().react(alexRoom().id, target, '👍', true);
		expect(server.sent.filter((s) => s.type === 'm.reaction')).toHaveLength(1);
		await sender().react(alexRoom().id, target, '👍', false);
		expect(server.sent.at(-1)!.type).toBe('m.room.redaction');
	});

	it('marks a voice message as one, so a bridge sends it that way', async () => {
		const uploadID = await sender().upload({
			name: 'voice-message.ogg',
			mimeType: 'audio/ogg',
			data: new Uint8Array([1])
		});
		const voice = { seconds: 2.5, waveform: [0, 1024] };
		const file = { uploadID, fileName: 'voice-message.ogg', mimeType: 'audio/ogg', voice };
		await sender().send(alexRoom().id, '', file, undefined, 'three');
		expect(server.sent[0].content).toMatchObject({
			msgtype: 'm.audio',
			info: { mimetype: 'audio/ogg', duration: 2500 },
			'org.matrix.msc3245.voice': {},
			'org.matrix.msc1767.audio': { duration: 2500, waveform: [0, 1024] }
		});
	});
});

describe('the switches', () => {
	const use = (extra: Record<string, string> = {}) => {
		vi.stubEnv('YAP_MATRIX_URL', server.url);
		vi.stubEnv('YAP_MATRIX_TOKEN', server.token);
		vi.stubEnv('YAP_ORIGIN', '');
		vi.stubEnv('YAP_SAMPLE', '');
		vi.stubEnv('YAP_ALLOW_SEND', '');
		for (const [name, value] of Object.entries(extra)) vi.stubEnv(name, value);
	};

	it('goes ahead of Beeper once set, and sends only when switched on', async () => {
		use();
		expect((await activeBackend(db, me)).id).toBe('matrix');
		expect(await matrix.reader(db, me)).toBeDefined();
		expect(await matrix.sender(db, me)).toBeUndefined();
		expect(await setMatrixSending(db, me, true)).toBe(false);
		// Neither the environment's permission nor the switch is enough by itself.
		use({ YAP_ALLOW_SEND: '1' });
		expect(await matrix.sender(db, me)).toBeUndefined();
		expect(await setMatrixSending(db, me, true)).toBe(true);
		expect(await matrix.sender(db, me)).toBeDefined();
		use();
		expect(await matrix.sender(db, me)).toBeUndefined();
	});

	it('is off with practice data, and on a copy away from the real address', () => {
		const env = { YAP_MATRIX_URL: 'http://synapse:8008', YAP_MATRIX_TOKEN: 'made-up' };
		expect(matrixConfig(env)).toBeDefined();
		expect(matrixConfig({ ...env, YAP_SAMPLE: '1' })).toBeUndefined();
		const away = { ...env, YAP_ORIGIN: 'https://real.example', BETTER_AUTH_URL: 'http://here' };
		expect(matrixConfig(away)).toBeUndefined();
		expect(matrixConfig({ ...away, YAP_LIVE: '1' })).toBeDefined();
	});

	it('has one file that can write to Matrix', () => {
		const folder = new URL('.', import.meta.url);
		const writers = readdirSync(folder)
			.filter((name) => !/(spec|standin)/.test(name))
			.filter((name) => /'(PUT|POST|DELETE)'/.test(readFileSync(new URL(name, folder), 'utf8')));
		// Signing bridges in and out; making a chat, which only the sender does; and sending.
		expect(writers).toEqual(['create.ts', 'provision.ts', 'send.ts']);
		const users = readdirSync(folder).filter(
			(name) =>
				!name.includes('spec') &&
				readFileSync(new URL(name, folder), 'utf8').includes("from './create.ts'")
		);
		expect(users).toEqual(['send.ts']);
		const paths = readFileSync(new URL('provision.ts', folder), 'utf8');
		expect(paths).not.toMatch(/create_dm|create_group|\/_matrix\/client/);
	});
});

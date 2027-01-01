import { eq } from 'drizzle-orm';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { madeUpWebm } from '../voice.standin.ts';
import { webmToOgg } from '../voice.ts';
import { beeperSender } from './beeper/send.ts';
import { standin, type Sending } from './beeper/standin.ts';
import { openDb, type Db } from './db/index.ts';
import { conversation, message as stored } from './db/schema.ts';
import {
	clearOutgoing,
	keepFile,
	outgoing,
	PER_MINUTE,
	reactTo,
	refresh,
	Refused,
	runDue,
	scheduleMessage,
	sendingOn,
	sendMessage,
	sendWaiting
} from './outbox.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const pretend: Sending = { token: 'made-up-send-token', sent: [] };
const server = standin({ accounts: [], chats: [], messages: {} }).serve(0, 'read', pretend);

let db: Db;
let port = 0;
let owner = 0;
let me = '';
const beeper = (token = pretend.token) => beeperSender(token, port);

beforeAll(async () => {
	db = await openDb({});
	if (!server.listening) await once(server, 'listening');
	port = (server.address() as AddressInfo).port;
});
afterAll(() => {
	server.close();
	vi.unstubAllEnvs();
});

beforeEach(async () => {
	pretend.sent = [];
	pretend.reacted = [];
	pretend.answer = undefined;
	pretend.status = undefined;
	me = `sender-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
	await db.insert(conversation).values({
		ownerId: me,
		id: 'chat',
		accountId: 'wa',
		chatId: '!real:pretend',
		channel: 'WhatsApp',
		kind: 'direct'
	});
});

const message = (id = 'one') => ({ id, conversationId: 'chat', text: 'On my way' });
const shown = async (at = NOW) => outgoing(db, me, ['chat'], at);

it('hands a message over once, however often the same tap arrives', async () => {
	await Promise.all([1, 2, 3].map(() => sendMessage(db, me, message(), beeper(), NOW)));
	await sendMessage(db, me, message(), beeper(), NOW);
	expect(pretend.sent).toEqual([{ chatId: '!real:pretend', text: 'On my way' }]);
	expect(await shown()).toMatchObject([{ state: 'sending' }]);
});

it('says sent only once Beeper confirms it', async () => {
	await sendMessage(db, me, message(), beeper(), NOW);
	pretend.status = 'PENDING';
	await refresh(db, me, beeper(), later(1000));
	expect(await shown()).toMatchObject([{ state: 'sending' }]);
	pretend.status = 'SUCCESS';
	await refresh(db, me, beeper(), later(2000));
	expect(await shown()).toMatchObject([{ state: 'sent', messageId: 'final-1' }]);
});

it('says so when the network refuses it, or nobody ever confirms', async () => {
	await sendMessage(db, me, message(), beeper(), NOW);
	pretend.status = 'FAIL_PERMANENT';
	await refresh(db, me, beeper(), later(1000));
	expect(await shown()).toMatchObject([{ state: 'failed' }]);

	pretend.status = undefined;
	await sendMessage(db, me, message('two'), beeper(), NOW);
	await refresh(db, me, beeper(), later(3 * 60_000));
	expect((await shown())[1]).toMatchObject({ state: 'unknown' });
	expect(pretend.sent).toHaveLength(2);
});

it('tells apart what certainly did not go from what may have', async () => {
	// A port that was just in use and is now closed: nothing is listening.
	const gone = standin({ accounts: [], chats: [], messages: {} }).serve(0, 'x');
	await once(gone, 'listening');
	const closed = (gone.address() as AddressInfo).port;
	await new Promise((done) => gone.close(done));
	await sendMessage(db, me, message('closed'), beeperSender('x', closed), NOW);
	await sendMessage(db, me, message('token'), beeper('wrong'), NOW);
	pretend.answer = 500;
	await sendMessage(db, me, message('broke'), beeper(), NOW);
	expect((await shown()).map((o) => [o.id, o.state])).toEqual(
		expect.arrayContaining([
			['closed', 'failed'],
			['token', 'failed'],
			['broke', 'unknown']
		])
	);
	// Clearing takes it off the screen; asking again with the same id still sends nothing.
	await clearOutgoing(db, me, 'broke');
	expect((await shown()).map((o) => o.id)).not.toContain('broke');
	pretend.answer = undefined;
	await sendMessage(db, me, message('broke'), beeper(), NOW);
	expect(pretend.sent).toHaveLength(1);
});

it('refuses another person’s chat, practice chats and a flood', async () => {
	await expect(sendMessage(db, 'someone-else', message(), beeper(), NOW)).rejects.toThrow(
		'No such'
	);
	await db.insert(conversation).values({
		ownerId: me,
		id: 'made-up',
		accountId: 'practice',
		chatId: 'made-up',
		channel: 'SMS',
		kind: 'direct'
	});
	const practice = { ...message(), conversationId: 'made-up' };
	await expect(sendMessage(db, me, practice, beeper(), NOW)).rejects.toThrow('No such');
	for (let i = 0; i < PER_MINUTE; i++) await sendMessage(db, me, message(`n${i}`), beeper(), NOW);
	await expect(sendMessage(db, me, message('extra'), beeper(), NOW)).rejects.toThrow('a lot');
	expect(pretend.sent).toHaveLength(PER_MINUTE);
});

it('is off without its own token and switch, and always in practice mode', () => {
	vi.stubEnv('BEEPER_TOKEN', 'read-token');
	vi.stubEnv('BEEPER_SEND_TOKEN', '');
	vi.stubEnv('YAP_SAMPLE', '');
	expect(sendingOn()).toBe(false);
	vi.stubEnv('BEEPER_SEND_TOKEN', 'send-token');
	vi.stubEnv('YAP_ALLOW_SEND', '');
	expect(sendingOn()).toBe(false);
	vi.stubEnv('YAP_ALLOW_SEND', '1');
	expect(sendingOn()).toBe(true);
	vi.stubEnv('YAP_SAMPLE', '1');
	expect(sendingOn()).toBe(false);
});

const heard = (id: string, extra: Partial<typeof stored.$inferInsert> = {}) =>
	db.insert(stored).values({
		ownerId: me,
		conversationId: 'chat',
		id,
		fromMe: false,
		at: NOW,
		text: 'Are you free Saturday?',
		...extra
	});

it('sends a reply as an answer to one message, and says nothing of it otherwise', async () => {
	await heard('theirs');
	await sendMessage(db, me, { ...message('r1'), replyToId: 'theirs' }, beeper(), NOW);
	await sendMessage(db, me, message('r2'), beeper(), NOW);
	expect(pretend.sent).toEqual([
		{ chatId: '!real:pretend', text: 'On my way', replyTo: 'theirs' },
		{ chatId: '!real:pretend', text: 'On my way' }
	]);
	expect(await shown()).toMatchObject([{ replyToId: 'theirs' }, {}]);
});

it('refuses a reply to a message that is not in the chat, or on a channel that cannot quote', async () => {
	await expect(
		sendMessage(db, me, { ...message('r1'), replyToId: 'nope' }, beeper(), NOW)
	).rejects.toBeInstanceOf(Refused);
	await db.insert(conversation).values({
		ownerId: me,
		id: 'voice',
		accountId: 'gv',
		chatId: '!voice:pretend',
		channel: 'Google Voice',
		kind: 'direct'
	});
	await db.insert(stored).values({
		ownerId: me,
		conversationId: 'voice',
		id: 'v1',
		at: NOW,
		text: 'hi'
	});
	await expect(
		sendMessage(
			db,
			me,
			{ id: 'r3', conversationId: 'voice', text: 'yes', replyToId: 'v1' },
			beeper(),
			NOW
		)
	).rejects.toThrow('cannot quote');
	expect(pretend.sent).toEqual([]);
});

it('keeps the message it answers when a reply is scheduled', async () => {
	await heard('theirs');
	const when = later(60 * 60_000);
	await scheduleMessage(db, me, { ...message('s1'), at: when, replyToId: 'theirs' }, NOW);
	expect(await shown()).toMatchObject([{ state: 'scheduled', replyToId: 'theirs' }]);
});

it('puts a reaction on a message and takes it off, and says which are yours', async () => {
	await heard('theirs', { reactions: ['👍'] });
	const react = (key: string, on: boolean) =>
		reactTo(db, me, { conversationId: 'chat', messageId: 'theirs', key, on }, beeper(), NOW);
	expect(await react('❤️', true)).toEqual({ myReactions: ['❤️'] });
	// Another tap on the same reaction does not add it twice.
	expect(await react('❤️', true)).toEqual({ myReactions: ['❤️'] });
	expect(await react('❤️', false)).toEqual({ myReactions: [] });
	expect(pretend.reacted).toEqual([
		{ chatId: '!real:pretend', messageId: 'theirs', key: '❤️', on: true },
		{ chatId: '!real:pretend', messageId: 'theirs', key: '❤️', on: true },
		{ chatId: '!real:pretend', messageId: 'theirs', key: '❤️', on: false }
	]);
	// Someone else's reaction is left alone throughout.
	const [row] = await db.select().from(stored).where(eq(stored.ownerId, me));
	expect(row.reactions).toEqual(['👍']);
});

it('refuses a reaction on a reaction, a deleted message, or a channel that cannot take one', async () => {
	await heard('words', { reaction: true });
	await heard('gone', { deleted: true });
	for (const messageId of ['words', 'gone', 'missing']) {
		await expect(
			reactTo(db, me, { conversationId: 'chat', messageId, key: '❤️', on: true }, beeper(), NOW)
		).rejects.toBeInstanceOf(Refused);
	}
	expect(pretend.reacted).toEqual([]);
});

it('does not say a reaction took if Beeper refused it', async () => {
	await heard('theirs');
	pretend.answer = 500;
	await expect(
		reactTo(
			db,
			me,
			{ conversationId: 'chat', messageId: 'theirs', key: '❤️', on: true },
			beeper(),
			NOW
		)
	).rejects.toBeInstanceOf(Refused);
	const [row] = await db.select().from(stored).where(eq(stored.ownerId, me));
	expect(row.myReactions).toEqual([]);
});

it('never hands a chat from another source to this one', async () => {
	const other = { ...beeper(), owns: (accountId: string) => accountId !== 'wa' };
	await expect(sendMessage(db, me, message(), other, NOW)).rejects.toThrow(Refused);
	const emoji = { conversationId: 'chat', messageId: 'm', key: '👍', on: true };
	await expect(reactTo(db, me, emoji, other, NOW)).rejects.toThrow('not connected');
	await scheduleMessage(db, me, { ...message('later'), at: later(3_600_000) }, NOW);
	await runDue(db, me, other, async () => undefined, later(3_600_000 + 4 * 60_000));
	expect(await shown()).toMatchObject([{ state: 'held' }]);
	await expect(sendWaiting(db, me, 'later', other, NOW)).rejects.toThrow(Refused);
	expect(pretend.sent).toEqual([]);
	expect(pretend.reacted).toEqual([]);
});

/** Two seconds of made-up audio, kept as the screen would before sending it. */
const record = (id = 'one', mimeType = 'audio/ogg', data = webmToOgg(madeUpWebm(100).webm)) =>
	keepFile(db, me, id, { name: 'voice-message.ogg', mimeType, data }, NOW);
const voiceNote = (id = 'one') => ({
	id,
	conversationId: 'chat',
	text: '',
	file: true,
	voice: { waveform: [0, 512, 1024] }
});

/** Says the chat takes voice messages, as ingest would from what Beeper said. */
const takesVoice = (voiceSeconds = 300) =>
	db.update(conversation).set({ voiceSeconds }).where(eq(conversation.id, 'chat'));

it('sends no voice message to a chat that takes none', async () => {
	await record();
	await expect(sendMessage(db, me, voiceNote(), beeper(), NOW)).rejects.toThrow(Refused);
	await expect(scheduleMessage(db, me, { ...voiceNote(), at: later(3_600_000) })).rejects.toThrow(
		Refused
	);
	expect(pretend.sent).toEqual([]);
});

it('sends a recording as a voice message, with its length read from the audio', async () => {
	await takesVoice();
	await record();
	const sent = await sendMessage(db, me, voiceNote(), beeper(), NOW);
	const seconds = 2 - 312 / 48_000;
	expect(sent.file?.voice).toEqual({ seconds, waveform: [0, 512, 1024] });
	expect(pretend.sent).toMatchObject([
		{ attachment: { mimeType: 'audio/ogg; codecs=opus', type: 'voice-note', duration: seconds } }
	]);
	// Beeper is told nothing it does not take.
	expect(pretend.sent[0].attachment).not.toHaveProperty('voice');
});

it('refuses a recording longer than the chat takes', async () => {
	await takesVoice(1);
	await record('one', 'audio/ogg', webmToOgg(madeUpWebm(200).webm));
	await expect(sendMessage(db, me, voiceNote(), beeper(), NOW)).rejects.toThrow('too long');
	expect(pretend.sent).toEqual([]);
});

it('keeps a voice message a voice message when it is scheduled', async () => {
	await takesVoice();
	await record();
	const held = await scheduleMessage(db, me, { ...voiceNote(), at: later(3_600_000) }, NOW);
	expect(held.file?.voice).toBeDefined();
	await sendWaiting(db, me, 'one', beeper(), later(1000));
	expect(pretend.sent).toMatchObject([{ attachment: { type: 'voice-note' } }]);
});

it('refuses words with a voice message, and what is not a recording', async () => {
	await takesVoice();
	await record();
	await expect(
		sendMessage(db, me, { ...voiceNote(), text: 'hello' }, beeper(), NOW)
	).rejects.toThrow('without words');
	await record('two', 'audio/ogg', new Uint8Array([1, 2, 3]));
	await expect(sendMessage(db, me, voiceNote('two'), beeper(), NOW)).rejects.toThrow(Refused);
	await record('three', 'audio/webm');
	await expect(sendMessage(db, me, voiceNote('three'), beeper(), NOW)).rejects.toThrow(Refused);
	expect(pretend.sent).toEqual([]);
});

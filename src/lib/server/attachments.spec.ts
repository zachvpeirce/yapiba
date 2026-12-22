import { once } from 'node:events';
import { beeperReader } from './backend/beeper.ts';
import type { AddressInfo } from 'node:net';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { attachmentLine, cleanName, cleanType, kindOf } from '../files.ts';
import { beeperApi } from './beeper/api.ts';
import { ingest } from './beeper/ingest.ts';
import { beeperSender } from './beeper/send.ts';
import { gvAccount, gvChat, history, settle, standin, type Sending } from './beeper/standin.ts';
import { openDb, type Db } from './db/index.ts';
import { conversation, message, outbox } from './db/schema.ts';
import { fileHeaders, serveAttachment } from './files.ts';
import { chat } from './messages.ts';
import {
	cancel,
	clearOutgoing,
	keepFile,
	keptFile,
	outgoing,
	purgeFiles,
	runDue,
	scheduleMessage,
	sendMessage
} from './outbox.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);
const DAY = 86_400_000;
const picture = new TextEncoder().encode('made-up picture bytes');

const sam = gvChat('15555550123', 'Sam Pretend');
const pretend = settle({
	accounts: [gvAccount],
	chats: [sam],
	messages: { [sam.id]: history(sam, 1, NOW) },
	files: { 'mxc://pretend/one': { type: 'image/png', data: picture } }
});
pretend.messages[sam.id][0].text = '';
pretend.messages[sam.id][0].attachments = [
	{
		id: 'mxc://pretend/one',
		type: 'img',
		fileName: 'dog.png',
		mimeType: 'image/png',
		fileSize: picture.length,
		size: { width: 40, height: 30 },
		srcURL: 'file:///pretend/dog.png'
	}
];
const messageId = pretend.messages[sam.id][0].id;

const sending: Sending = { token: 'made-up-send-token', sent: [], uploads: [] };
const beeper = standin(pretend);
const server = beeper.serve(0, 'read', sending);
let db: Db;
let port = 0;
let owner = 0;
let me = '';
let here = '';
const sender = () => beeperSender(sending.token, port);
const reader = () => beeperReader(beeperApi('read', port));

beforeAll(async () => {
	db = await openDb({});
	if (!server.listening) await once(server, 'listening');
	port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());

beforeEach(async () => {
	sending.sent = [];
	sending.uploads = [];
	sending.answer = undefined;
	me = `files-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
	await ingest(db, me, beeperReader(beeper.api), { now: () => NOW, pause: 0 });
	[{ id: here }] = await db.select().from(conversation).where(eq(conversation.ownerId, me));
});

const wanted = () => ({ chat: here, message: messageId, n: 0 });
const keep = (id: string, at = NOW) =>
	keepFile(db, me, id, { name: 'cat.png', mimeType: 'image/png', data: picture }, at);

it('tells a screen about a file without saying where Beeper keeps it', async () => {
	const page = await chat(db, me, { conversation: here });
	expect(page.messages[0].attachments).toEqual([
		{
			type: 'img',
			name: 'dog.png',
			mimeType: 'image/png',
			bytes: picture.length,
			width: 40,
			height: 30
		}
	]);
	expect(JSON.stringify(page)).not.toContain('pretend/');
	const [row] = await db.select().from(conversation).where(eq(conversation.ownerId, me));
	expect(row.lastText).toBe('Photo');
});

it('streams a file from Beeper, and a part of one', async () => {
	const whole = (await serveAttachment(db, me, reader(), wanted()))!;
	expect(whole.status).toBe(200);
	expect(whole.headers.get('content-type')).toBe('image/png');
	expect(whole.headers.get('x-content-type-options')).toBe('nosniff');
	expect(new Uint8Array(await whole.arrayBuffer())).toEqual(picture);

	const part = (await serveAttachment(db, me, reader(), wanted(), 'bytes=0-3'))!;
	expect(part.status).toBe(206);
	expect(part.headers.get('content-range')).toBe(`bytes 0-3/${picture.length}`);
	expect(await part.text()).toBe('made');
});

it('gives nothing for another person, another message or another place in it', async () => {
	await ensureUser(db, { id: 'stranger', name: 'S', email: 's@example.com' });
	expect(await serveAttachment(db, 'stranger', reader(), wanted())).toBeUndefined();
	expect(await serveAttachment(db, me, reader(), { ...wanted(), n: 1 })).toBeUndefined();
	expect(await serveAttachment(db, me, reader(), { ...wanted(), message: 'no' })).toBeUndefined();
});

it('asks where a file is now when the stored address no longer works', async () => {
	const row = and(eq(message.ownerId, me), eq(message.id, messageId));
	await db
		.update(message)
		.set({ attachments: [{ type: 'img', url: 'file:///gone.png' }] })
		.where(row);
	const got = (await serveAttachment(db, me, reader(), wanted()))!;
	expect(await got.text()).toBe('made-up picture bytes');
	expect((await db.select().from(message).where(row))[0].attachments[0].id).toBe(
		'mxc://pretend/one'
	);
});

it('only asks Beeper to serve its own kinds of address', async () => {
	await expect(reader().file('https://example.com/x.png')).rejects.toThrow('does not hold');
	await expect(reader().file('/etc/hosts')).rejects.toThrow('does not hold');
});

it('never opens a page or a script in the browser', () => {
	for (const type of ['text/html', 'image/svg+xml', 'application/pdf', 'application/javascript']) {
		const headers = fileHeaders(type, 'x');
		expect(headers['content-type']).toBe('application/octet-stream');
		expect(headers['content-disposition']).toMatch(/^attachment;/);
	}
	expect(fileHeaders('image/jpeg; charset=x', 'a b.jpg')['content-disposition']).toBe(
		"inline; filename*=UTF-8''a%20b.jpg"
	);
	expect(kindOf({ type: 'img', mimeType: 'image/svg+xml' })).toBe('file');
	expect(cleanName('../../etc/\r\npasswd')).toBe('....etcpasswd');
	expect(cleanType('text/html\r\nx: y')).toBe('application/octet-stream');
	expect(attachmentLine([{ type: 'audio', voice: true }])).toBe('Voice message');
});

const say = (id: string, text = 'Look') => ({ id, conversationId: here, text, file: true });

it('gives Beeper the file and then the message that carries it, once', async () => {
	await keep('one');
	const sent = await sendMessage(db, me, say('one'), sender(), NOW);
	await sendMessage(db, me, say('one'), sender(), NOW);
	expect(sent.file).toEqual({ name: 'cat.png', mimeType: 'image/png', bytes: picture.length });
	expect(sending.uploads).toEqual([{ name: 'cat.png', type: 'image/png', bytes: picture }]);
	expect(sending.sent).toEqual([
		{
			chatId: sam.id,
			text: 'Look',
			attachment: { uploadID: 'upload-1', fileName: 'cat.png', mimeType: 'image/png' }
		}
	]);
});

it('sends a file with no words', async () => {
	await keep('wordless');
	await sendMessage(db, me, say('wordless', ''), sender(), NOW);
	expect(sending.sent[0]).toMatchObject({ text: '', attachment: { uploadID: 'upload-1' } });
});

it('refuses a message whose file never arrived', async () => {
	await expect(sendMessage(db, me, say('missing'), sender(), NOW)).rejects.toThrow(
		'did not arrive'
	);
	expect(sending.sent).toEqual([]);
});

it('says it certainly did not go when Beeper will not take the file', async () => {
	await keep('refused');
	const wrong = beeperSender('wrong-token', port);
	const result = await sendMessage(db, me, say('refused'), wrong, NOW);
	expect(result.state).toBe('failed');
	expect(sending.sent).toEqual([]);
});

it('keeps a scheduled file and sends it when its time comes', async () => {
	await keep('later');
	const at = later(3_600_000);
	await scheduleMessage(db, me, { ...say('later'), at }, NOW);
	await purgeFiles(db, later(3 * DAY));
	expect(await keptFile(db, me, 'later')).toBeDefined();
	expect(sending.uploads).toEqual([]);

	await runDue(db, me, sender(), async () => undefined, later(3_600_000 + 4 * 60_000));
	expect(sending.uploads).toHaveLength(1);
	expect(sending.sent).toHaveLength(1);
});

it('never sends the words alone if the file has gone', async () => {
	await keep('lost');
	await scheduleMessage(db, me, { ...say('lost'), at: later(3_600_000) }, NOW);
	await db.execute(`delete from outbox_file where id = 'lost' and owner_id = '${me}'`);
	await runDue(db, me, sender(), async () => undefined, later(3_600_000 + 4 * 60_000));
	expect(sending.sent).toEqual([]);
});

it('throws copies away a day after they are done with, and no sooner', async () => {
	await keep('never-sent');
	await keep('cancelled');
	await scheduleMessage(db, me, { ...say('cancelled'), at: later(3_600_000) }, NOW);
	await cancel(db, me, 'cancelled', NOW);
	await keep('failed');
	sending.answer = 400;
	await sendMessage(db, me, say('failed'), sender(), NOW);

	const left = async () =>
		Promise.all(
			['never-sent', 'cancelled', 'failed'].map(async (id) => !!(await keptFile(db, me, id)))
		);
	await purgeFiles(db, later(DAY / 2));
	expect(await left()).toEqual([true, true, true]);
	await purgeFiles(db, later(2 * DAY));
	// One that did not go keeps its file until you clear it.
	expect(await left()).toEqual([false, false, true]);
	await clearOutgoing(db, me, 'failed');
	await db
		.update(outbox)
		.set({ updatedAt: NOW })
		.where(and(eq(outbox.ownerId, me), eq(outbox.id, 'failed')));
	await purgeFiles(db, later(2 * DAY));
	expect(await left()).toEqual([false, false, false]);
	expect(await outgoing(db, me, [here], later(2 * DAY))).toEqual([]);
});

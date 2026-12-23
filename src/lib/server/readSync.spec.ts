/** "Sync read status": what the message source is told, against the pretend Beeper and Matrix. */
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../general.ts';
import { parseAutomationYaml } from '../automations/parser.ts';
import { dispatchAutomationEventNow } from './automations/events.ts';
import { createRule } from './automations/store.ts';
import { beeperSender } from './beeper/send.ts';
import { standin, type Sending } from './beeper/standin.ts';
import { setChannel } from './channels.ts';
import { openDb, type Db } from './db/index.ts';
import { conversation, message } from './db/schema.ts';
import { matrixSender } from './matrix/send.ts';
import { matrixStandin } from './matrix/standin.ts';
import { mark, markSeen, restoreMarks } from './messages.ts';
import { syncMarkLater, syncRead } from './outbox.ts';
import { ensureUser } from './records.ts';

const at = (minute: number) => new Date(Date.UTC(2026, 11, 7, 12, minute));
const sending: Sending = { token: 'send', sent: [] };
const server = standin({ accounts: [], chats: [], messages: {} }).serve(0, 'read', sending);
let db: Db;
let port = 0;
let made = 0;
let me = '';

const beeper = () => beeperSender(sending.token, port);

beforeAll(async () => {
	if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
	port = (server.address() as AddressInfo).port;
	db = await openDb({});
});

afterAll(() => {
	setGeneral(defaultGeneral());
	server.close();
});

/** A new owner with one unread chat: a message at minute 1 and another at minute 2. */
beforeEach(async () => {
	setGeneral({ ...defaultGeneral(), syncReadStatus: true });
	sending.marked = [];
	me = `read-${++made}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
	await db.insert(conversation).values({
		ownerId: me,
		id: 'c',
		accountId: 'x',
		chatId: '!c:pretend',
		channel: 'WhatsApp',
		kind: 'direct',
		unreadCount: 2,
		lastMessageAt: at(2)
	});
	await db.insert(message).values(
		[1, 2].map((n) => ({
			ownerId: me,
			conversationId: 'c',
			id: `m${n}`,
			at: at(n),
			fromMe: false,
			text: 'Made-up message'
		}))
	);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 200));

describe('syncing read status', () => {
	it('tells Beeper no further than what was on screen', async () => {
		await syncRead(db, me, 'read', [{ id: 'c', at: at(1) }], beeper());
		expect(sending.marked).toEqual([{ chatId: '!c:pretend', as: 'read', messageId: 'm1' }]);
	});

	it('marks unread', async () => {
		await syncRead(db, me, 'unread', [{ id: 'c', at: at(2) }], beeper());
		expect(sending.marked).toEqual([{ chatId: '!c:pretend', as: 'unread' }]);
	});

	it('says nothing with the setting off, or the channel paused', async () => {
		setGeneral(defaultGeneral());
		await syncRead(db, me, 'read', [{ id: 'c', at: at(2) }], beeper());
		setGeneral({ ...defaultGeneral(), syncReadStatus: true });
		await setChannel(db, me, 'WhatsApp', false);
		await syncRead(db, me, 'read', [{ id: 'c', at: at(2) }], beeper());
		expect(sending.marked).toEqual([]);
	});

	it('carries on quietly when Beeper refuses', async () => {
		const wrong = beeperSender('wrong', port);
		await expect(
			syncRead(db, me, 'read', [{ id: 'c', at: at(2) }], wrong)
		).resolves.toBeUndefined();
		expect(sending.marked).toEqual([]);
	});

	it('reports a chat as newly read only once', async () => {
		expect(await markSeen(db, me, ['c'])).toEqual(['c']);
		expect(await markSeen(db, me, ['c'])).toEqual([]);
	});

	it('waits out Undo after a tap', async () => {
		const target = [{ id: 'c', at: at(2) }];
		const before = await mark(db, me, 'read', target);
		syncMarkLater(db, me, 'read', target, beeper(), 50);
		await restoreMarks(db, me, before);
		await settle();
		expect(sending.marked).toEqual([]);

		await mark(db, me, 'read', target);
		syncMarkLater(db, me, 'read', target, beeper(), 50);
		await settle();
		expect(sending.marked).toEqual([{ chatId: '!c:pretend', as: 'read', messageId: 'm2' }]);
	});

	it('syncs a rule step only when it asks, and only a change', async () => {
		const rule = (extra: string) => `
name: Read it
on:
  kind: message.received
steps:
  - action: conversation.flag
    unread: false
${extra}`;
		const run = (id: string) =>
			dispatchAutomationEventNow(
				db,
				{
					kind: 'message.received',
					ownerId: me,
					conversationId: 'c',
					message: {
						id,
						at: at(2),
						fromMe: false,
						reaction: false,
						channel: 'WhatsApp',
						hasAttachments: false
					}
				},
				undefined,
				beeper()
			);
		await createRule(db, me, { yaml: rule('    sync: true'), enabled: true });
		await run('m1');
		await run('m2');
		expect(sending.marked).toEqual([{ chatId: '!c:pretend', as: 'read', messageId: 'm2' }]);
		expect(parseAutomationYaml(rule('').replace('unread: false', 'sync: true')).ok).toBe(false);
	});

	it('keeps a rule without sync here', async () => {
		await createRule(db, me, {
			yaml: `
name: Read it here
on:
  kind: message.received
steps:
  - action: conversation.flag
    unread: false
`,
			enabled: true
		});
		await dispatchAutomationEventNow(
			db,
			{
				kind: 'message.received',
				ownerId: me,
				conversationId: 'c',
				message: {
					id: 'm2',
					at: at(2),
					fromMe: false,
					reaction: false,
					channel: 'WhatsApp',
					hasAttachments: false
				}
			},
			undefined,
			beeper()
		);
		expect(sending.marked).toEqual([]);
		expect(await markSeen(db, me, ['c'])).toEqual([]);
	});

	it('sets and clears Matrix read markers', async () => {
		const matrix = await matrixStandin();
		const room = matrix.pretend.rooms[0];
		const sender = matrixSender({
			url: matrix.url,
			token: matrix.token,
			bridges: [],
			secret: matrix.provisioningSecret
		});
		await sender.markUnread!(room.id);
		expect(room.markedUnread).toBe(true);
		const newest = room.timeline.at(-1)!.event_id;
		await sender.markRead!(room.id, newest);
		expect(room).toMatchObject({ readUpTo: newest, markedUnread: false });
		await matrix.close();
	});
});

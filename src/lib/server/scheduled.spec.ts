import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../general.ts';
import { emptyContact } from '../contact.ts';
import { fromHomeInput, sendTime } from '../rules.ts';
import { beeperSender } from './beeper/send.ts';
import { standin, type Sending } from './beeper/standin.ts';
import { openDb, type Db } from './db/index.ts';
import { channelIdentity, conversation, message, participant, person, task } from './db/schema.ts';
import { chat, inbox, mark, summarise } from './messages.ts';
import {
	cancel,
	heldNotice,
	LATE,
	outgoing,
	refresh,
	reschedule,
	restore,
	runDue,
	scheduleMessage,
	sendWaiting,
	type TheirLatest
} from './outbox.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const PICKED = new Date('2026-12-08T20:00:00Z');
const MINUTE = 60_000;
const after = (ms: number) => new Date(PICKED.getTime() + ms);
/** Past the latest time it could have been given, and not yet late. */
const DUE = after(4 * MINUTE);

const pretend: Sending = { token: 'made-up-send-token', sent: [] };
const server = standin({ accounts: [], chats: [], messages: {} }).serve(0, 'read', pretend);
let db: Db;
let port = 0;
let owner = 0;
let me = '';
const beeper = () => beeperSender(pretend.token, port);
const quiet: TheirLatest = async () => undefined;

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
	pretend.answer = undefined;
	pretend.status = undefined;
	me = `scheduler-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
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

const schedule = (id = 'one') =>
	scheduleMessage(db, me, { id, conversationId: 'chat', text: 'Happy birthday', at: PICKED }, NOW);
const only = async (at = NOW) => (await outgoing(db, me, ['chat'], at))[0];
const tasks = async () =>
	(await db.select().from(task).where(eq(task.ownerId, me))).map(
		(r) => r.data as { id: string; status: string; reason: string }
	);

async function contact(extra: object = {}) {
	const data = {
		...emptyContact(),
		id: 'pat',
		name: { given: 'Pat' },
		tier: 'Friend',
		about: '',
		identities: [],
		notes: [],
		...extra
	};
	await db.insert(person).values({ ownerId: me, id: 'pat', data });
	await db.insert(channelIdentity).values({
		ownerId: me,
		id: 'handle',
		channel: 'WhatsApp',
		handle: '+15555550100',
		normalised: '+15555550100',
		contactId: 'pat',
		confirmed: true
	});
	await db
		.insert(participant)
		.values({ ownerId: me, conversationId: 'chat', identityId: 'handle' });
}

it('goes 1 to 3 minutes either side of the time picked, never on a round minute', () => {
	for (const wanted of ['2026-12-08T20:00:00Z', '2026-12-08T20:02:00Z', '2026-12-08T20:07:00Z']) {
		for (let i = 0; i < 1000; i++) {
			const at = sendTime(new Date(wanted), i / 1000);
			const off = Math.abs(at.getTime() - Date.parse(wanted));
			expect(off).toBeGreaterThanOrEqual(MINUTE);
			expect(off).toBeLessThanOrEqual(3 * MINUTE);
			expect(at.getUTCMinutes() % 5).not.toBe(0);
		}
	}
});

it('reads a picked time as home time, summer and winter', () => {
	setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' });
	expect(fromHomeInput('2026-12-09T09:00')).toEqual(new Date('2026-12-09T14:00:00Z'));
	expect(fromHomeInput('2027-07-09T09:00')).toEqual(new Date('2027-07-09T13:00:00Z'));
	expect(fromHomeInput('soon')).toBeUndefined();
	setGeneral(defaultGeneral());
});

it('tells Beeper nothing until it is due, then sends once', async () => {
	const made = await schedule();
	expect(made.state).toBe('scheduled');
	expect(Math.abs(made.sendAt!.getTime() - PICKED.getTime())).toBeLessThanOrEqual(3 * MINUTE);
	await runDue(db, me, beeper(), quiet, after(-4 * MINUTE));
	expect(pretend.sent).toHaveLength(0);
	await Promise.all([1, 2, 3].map(() => runDue(db, me, beeper(), quiet, DUE)));
	await runDue(db, me, beeper(), quiet, DUE);
	expect(pretend.sent).toEqual([{ chatId: '!real:pretend', text: 'Happy birthday' }]);
});

it('refuses a time too close to now', async () => {
	await expect(
		scheduleMessage(db, me, { id: 'x', conversationId: 'chat', text: 'Hi', at: NOW }, NOW)
	).rejects.toThrow('5 minutes');
});

it('holds one that is late, with a task, and sends it only when you say', async () => {
	await schedule();
	await runDue(db, me, beeper(), quiet, after(LATE + 4 * MINUTE));
	expect(pretend.sent).toHaveLength(0);
	expect(await only()).toMatchObject({ state: 'held' });
	expect(await tasks()).toMatchObject([{ id: 'held-one', status: 'todo' }]);
	expect(await heldNotice(db, me)).toMatchObject({ count: 1, conversationId: 'chat' });

	await sendWaiting(db, me, 'one', beeper(), after(LATE * 2));
	expect(pretend.sent).toHaveLength(1);
	expect(await tasks()).toMatchObject([{ status: 'done' }]);
	expect(await heldNotice(db, me)).toBeUndefined();
});

it('holds it when they wrote since, whether or not it has been read in yet', async () => {
	await schedule();
	await runDue(db, me, beeper(), async () => new Date('2026-12-08T19:00:00Z'), DUE);
	expect(await only()).toMatchObject({ state: 'held', problem: expect.stringContaining('wrote') });

	await reschedule(db, me, 'one', after(60 * MINUTE), DUE);
	await db
		.update(conversation)
		.set({ theirLastAt: new Date('2026-12-08T20:30:00Z') })
		.where(eq(conversation.ownerId, me));
	await runDue(db, me, beeper(), quiet, after(64 * MINUTE));
	expect(await only()).toMatchObject({ state: 'held' });
	expect(pretend.sent).toHaveLength(0);
});

it('holds it for someone marked do not contact', async () => {
	await contact({ doNotContact: true });
	await schedule();
	await runDue(db, me, beeper(), quiet, DUE);
	expect(await only()).toMatchObject({ state: 'held' });
	expect(await tasks()).toMatchObject([{ personId: 'pat' }]);
});

it('tries again while it certainly has not gone, but never when it may have', async () => {
	await schedule();
	const closed: TheirLatest = async () => {
		throw new Error('closed');
	};
	await runDue(db, me, beeper(), closed, DUE);
	expect(await only()).toMatchObject({ state: 'scheduled' });

	// Beeper says no outright: nothing went, so it waits and tries again.
	pretend.answer = 400;
	await runDue(db, me, beeper(), quiet, after(5 * MINUTE));
	expect(await only()).toMatchObject({ state: 'scheduled' });
	// Beeper fails in a way that proves nothing.
	pretend.answer = 500;
	await runDue(db, me, beeper(), quiet, after(6 * MINUTE));
	expect(await only(DUE)).toMatchObject({ state: 'unknown' });
	pretend.answer = undefined;
	await runDue(db, me, beeper(), quiet, after(7 * MINUTE));
	expect(pretend.sent).toHaveLength(2);
});

it('cancels, and Undo after its time waits instead of sending', async () => {
	await schedule();
	await cancel(db, me, 'one', NOW);
	await runDue(db, me, beeper(), quiet, DUE);
	expect(await only()).toBeUndefined();
	await restore(db, me, 'one', DUE);
	expect(await only()).toMatchObject({ state: 'held' });
	await runDue(db, me, beeper(), quiet, DUE);
	expect(pretend.sent).toHaveLength(0);
});

it('cannot cancel one already on its way', async () => {
	await schedule();
	await runDue(db, me, beeper(), quiet, DUE);
	await expect(cancel(db, me, 'one', DUE)).rejects.toThrow('no longer waiting');
});

it('closes what you owed them once it has gone, but nothing added since', async () => {
	await contact();
	const owed = (id: string, since: Date) => ({
		ownerId: me,
		id,
		data: {
			id,
			type: 'reply',
			personId: 'pat',
			title: 'Reply',
			reason: '',
			assignee: 'me',
			priority: 'Medium',
			since,
			status: 'todo'
		}
	});
	await db
		.insert(task)
		.values([owed('before', new Date('2026-12-07T00:00:00Z')), owed('after', after(0))]);
	await schedule();
	await runDue(db, me, beeper(), quiet, DUE);
	pretend.status = 'SUCCESS';
	await refresh(db, me, beeper(), after(4 * MINUTE + 1000));
	expect((await tasks()).map((t) => [t.id, t.status]).sort()).toEqual([
		['after', 'todo'],
		['before', 'done']
	]);
});

it('marks a conversation as scheduled and replied to until cancelled, held, or answered over', async () => {
	const query = { kind: 'all' as const, channel: 'all' as const, unread: false, search: '' };
	const row = async (id = 'chat') =>
		(await inbox(db, me, { ...query, unanswered: false })).rows.find(
			(r) => r.conversation.id === id
		)?.conversation;
	const waitingIds = async () =>
		(await inbox(db, me, { ...query, unanswered: true })).rows.map((r) => r.conversation.id);
	const scheduledIds = async () =>
		(await inbox(db, me, { ...query, unanswered: false, scheduled: true })).rows.map(
			(r) => r.conversation.id
		);

	await db.insert(message).values({
		ownerId: me,
		conversationId: 'chat',
		id: 'm1',
		at: new Date('2026-12-08T17:00:00Z'),
		fromMe: false,
		text: 'Are you free tonight?'
	});
	await summarise(db, me, 'chat');
	expect(await row()).toMatchObject({ unanswered: true });
	expect((await row())?.scheduled).toBeUndefined();
	expect(await waitingIds()).toContain('chat');
	expect(await scheduledIds()).toEqual([]);

	// Scheduling a reply marks it scheduled and no longer unanswered (in both inbox and chat views).
	await schedule();
	expect(await row()).toMatchObject({ unanswered: false, scheduled: true });
	expect((await chat(db, me, { conversation: 'chat' })).conversations[0]).toMatchObject({
		unanswered: false,
		scheduled: true
	});
	expect(await waitingIds()).not.toContain('chat');
	expect(await scheduledIds()).toEqual(['chat']);

	// Cancelling removes the scheduled icon and restores unanswered; Undo restores both.
	await cancel(db, me, 'one', NOW);
	expect(await row()).toMatchObject({ unanswered: true });
	expect((await row())?.scheduled).toBeUndefined();
	expect(await waitingIds()).toContain('chat');
	expect(await scheduledIds()).toEqual([]);

	await restore(db, me, 'one', NOW);
	expect(await row()).toMatchObject({ unanswered: false, scheduled: true });
	expect(await waitingIds()).not.toContain('chat');

	// A newer incoming message makes it unanswered again while the scheduled icon remains.
	await db.insert(message).values({
		ownerId: me,
		conversationId: 'chat',
		id: 'm2',
		at: new Date('2026-12-08T18:30:00Z'),
		fromMe: false,
		text: 'Actually, can we do 7?'
	});
	await summarise(db, me, 'chat');
	expect(await row()).toMatchObject({ unanswered: true, scheduled: true });
	expect(await waitingIds()).toContain('chat');

	// Rescheduling after the newer message answers it again.
	await reschedule(db, me, 'one', after(60 * MINUTE), new Date('2026-12-08T18:35:00Z'));
	expect(await row()).toMatchObject({ unanswered: false, scheduled: true });
	expect(await waitingIds()).not.toContain('chat');

	// Holding the scheduled message clears the scheduled mark and returns it to unanswered.
	await runDue(db, me, beeper(), quiet, after(60 * MINUTE + LATE + 4 * MINUTE));
	expect(await row()).toMatchObject({ unanswered: true });
	expect((await row())?.scheduled).toBeUndefined();
	expect(await scheduledIds()).toEqual([]);
});

it('clears a prior manual needs-reply flag when scheduling, while allowing re-flagging after', async () => {
	const query = { kind: 'all' as const, channel: 'all' as const, unread: false, search: '' };
	const row = async () =>
		(await inbox(db, me, { ...query, unanswered: false })).rows.find(
			(r) => r.conversation.id === 'chat'
		)?.conversation;

	const at = new Date('2026-12-08T17:00:00Z');
	await db.insert(message).values({
		ownerId: me,
		conversationId: 'chat',
		id: 'm-me',
		at,
		fromMe: true,
		text: 'Checking in'
	});
	await summarise(db, me, 'chat');
	await mark(db, me, 'needsReply', [{ id: 'chat', at }]);
	expect(await row()).toMatchObject({ unanswered: true, flagged: true });

	await schedule();
	expect(await row()).toMatchObject({ unanswered: false, flagged: false, scheduled: true });

	// Manually flagging after scheduling still overrides.
	await mark(db, me, 'needsReply', [{ id: 'chat', at }]);
	expect(await row()).toMatchObject({ unanswered: true, flagged: true, scheduled: true });
});

it('counts a scheduled reply on another direct chat with the same contact as answering', async () => {
	await contact();
	await db.insert(conversation).values({
		ownerId: me,
		id: 'chat-sms',
		accountId: 'sms',
		chatId: '!sms:pretend',
		channel: 'SMS',
		kind: 'direct',
		theirLastAt: new Date('2026-12-08T16:00:00Z')
	});
	await db.insert(channelIdentity).values({
		ownerId: me,
		id: 'handle-sms',
		channel: 'SMS',
		handle: '+15555550100',
		normalised: '+15555550100',
		contactId: 'pat',
		confirmed: true
	});
	await db
		.insert(participant)
		.values({ ownerId: me, conversationId: 'chat-sms', identityId: 'handle-sms' });
	await db.insert(message).values([
		{
			ownerId: me,
			conversationId: 'chat',
			id: 'wa-1',
			at: new Date('2026-12-08T17:00:00Z'),
			fromMe: false,
			text: 'Hey on WhatsApp'
		},
		{
			ownerId: me,
			conversationId: 'chat-sms',
			id: 'sms-1',
			at: new Date('2026-12-08T16:00:00Z'),
			fromMe: true,
			text: 'Earlier SMS'
		}
	]);
	await summarise(db, me, 'chat');
	await summarise(db, me, 'chat-sms');

	await scheduleMessage(
		db,
		me,
		{ id: 'sms-later', conversationId: 'chat-sms', text: 'Replying via SMS', at: PICKED },
		NOW
	);

	const rows = (
		await inbox(db, me, {
			kind: 'all',
			channel: 'all',
			unread: false,
			unanswered: false,
			search: ''
		})
	).rows;
	const wa = rows.find((r) => r.conversation.id === 'chat')!.conversation;
	const sms = rows.find((r) => r.conversation.id === 'chat-sms')!.conversation;
	expect(wa.unanswered).toBe(false);
	expect(wa.scheduled).toBeUndefined();
	expect(sms.scheduled).toBe(true);
});

it('lists what is written: the chats named and those with a message waiting to go', async () => {
	await db.insert(conversation).values(
		['drafted', 'quiet'].map((id) => ({
			ownerId: me,
			id,
			accountId: 'wa',
			chatId: `!${id}:pretend`,
			channel: 'WhatsApp',
			kind: 'direct' as const
		}))
	);
	await db.update(conversation).set({ lastMessageAt: NOW }).where(eq(conversation.ownerId, me));
	await schedule();
	const page = async (written: string[]) =>
		inbox(
			db,
			me,
			{ kind: 'all', channel: 'all', unread: false, unanswered: false, search: '', written },
			{ archived: true }
		);
	const both = await page(['drafted']);
	expect(both.rows.map((r) => r.conversation.id).sort()).toEqual(['chat', 'drafted']);
	expect(both.total).toBe(2);
	expect(both.rows.find((r) => r.conversation.id === 'chat')?.scheduled).toEqual({
		text: 'Happy birthday',
		at: PICKED
	});
	expect((await page([])).rows.map((r) => r.conversation.id)).toEqual(['chat']);
});

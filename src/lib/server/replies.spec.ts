/** What waits and "how soon" as the Messages list shows them, on made-up chats. */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { setChannel } from './channels.ts';
import { openDb, type Db } from './db/index.ts';
import { channelIdentity, conversation, message, participant, person } from './db/schema.ts';
import { inbox, judgeWaiting, mark, summarise, setNoReplies } from './messages.ts';
import { ensureUser } from './records.ts';

const owner = 'me';
const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000);
const ask = (unanswered = false) =>
	inbox(db, owner, { kind: 'all', channel: 'all', unread: false, unanswered, search: '' });
let db: Db;

async function chat(
	id: string,
	said: [number, boolean, string][],
	kind: 'direct' | 'group' = 'direct'
) {
	await db.insert(conversation).values({
		ownerId: owner,
		id,
		accountId: 'x',
		chatId: `!${id}:pretend`,
		channel: 'SMS',
		kind
	});
	await db.insert(message).values(
		said.map(([hours, fromMe, text], i) => ({
			ownerId: owner,
			conversationId: id,
			id: `${id}-${i}`,
			at: hoursAgo(hours),
			fromMe,
			text
		}))
	);
	await summarise(db, owner, id);
}

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'Me', email: 'me@example.com' });
	await chat('closed', [
		[3, true, 'see you at six'],
		[2, false, 'Sounds good']
	]);
	await chat('tonight', [[2, false, 'Are you free tonight?']]);
	await chat('stale', [[30, false, 'Are you free tonight?']]);
	await chat('plain', [[1, false, 'Here is the photo']]);
});

describe('the Messages list', () => {
	it('counts a closing "sounds good" as waiting too', async () => {
		const waiting = (await ask(true)).rows.map((r) => r.conversation.id).sort();
		expect(waiting).toEqual(['closed', 'plain', 'stale', 'tonight']);
		const closed = (await ask()).rows.find((r) => r.conversation.id === 'closed');
		expect(closed?.conversation.unanswered).toBe(true);
	});

	it('marks how soon while it still means something', async () => {
		const soon = Object.fromEntries(
			(await ask()).rows.map((r) => [r.conversation.id, r.conversation.soon])
		);
		expect(soon).toEqual({
			closed: undefined,
			tonight: 'now',
			stale: undefined,
			plain: undefined
		});
	});

	it('judges rows stored before the rules', async () => {
		await db.update(conversation).set({ soon: null });
		await judgeWaiting(db);
		expect((await ask(true)).rows).toHaveLength(4);
		expect((await ask()).rows.some((r) => r.conversation.soon === 'now')).toBe(true);
	});
});

describe('automated senders', () => {
	const find = async (id: string) =>
		(await ask()).rows.find((r) => r.conversation.id === id)!.conversation;

	it('do not wait, unless you have written to them or asked to be reminded', async () => {
		await chat('code', [[5, false, 'Your verification code is 1234']]);
		await chat('answered', [
			[6, false, 'Your verification code is 1234'],
			[5, true, 'who is this?'],
			[4, false, 'Your verification code is 5678']
		]);
		await chat('door', [[5, false, 'The door code is 4821, see you soon?']]);
		expect(await find('code')).toMatchObject({ automated: true, unanswered: false });
		expect(await find('answered')).toMatchObject({ unanswered: true });
		expect(await find('door')).toMatchObject({ unanswered: true });
		const waiting = (await ask(true)).rows.map((r) => r.conversation.id);
		expect(waiting).not.toContain('code');

		await db
			.update(conversation)
			.set({ needsReplyAt: new Date() })
			.where(eq(conversation.id, 'code'));
		expect(await find('code')).toMatchObject({ unanswered: true });
	});

	it('wait once you ask to expect replies, even after "No reply needed"', async () => {
		await chat('lounge', [[5, false, 'You have been removed from the lounge waitlist']]);
		await db
			.update(conversation)
			.set({ noReplyAt: new Date() })
			.where(eq(conversation.id, 'lounge'));
		expect(await find('lounge')).toMatchObject({ automated: true, unanswered: false });

		// Undoing "never" changes nothing else.
		await setNoReplies(db, owner, 'lounge', false);
		expect(await find('lounge')).toMatchObject({ unanswered: false });

		await setNoReplies(db, owner, 'lounge', false, true);
		await judgeWaiting(db);
		const lounge = await find('lounge');
		expect(lounge).toMatchObject({ unanswered: true });
		expect(lounge.automated).toBeUndefined();
		const waiting = (await ask(true)).rows.map((r) => r.conversation.id);
		expect(waiting).toContain('lounge');
	});
});

describe('a group chat', () => {
	const group = async () =>
		(await ask()).rows.find((r) => r.conversation.id === 'hike')!.conversation;
	const listed = async () => (await ask(true)).rows.some((r) => r.conversation.id === 'hike');
	const say = async (id: string, to: string, hours: number, fromMe: boolean, text: string) => {
		await db
			.insert(message)
			.values({ ownerId: owner, conversationId: to, id, at: hoursAgo(hours), fromMe, text });
		await summarise(db, owner, to);
	};
	const skip = async () =>
		mark(db, owner, 'noReply', [{ id: 'hike', at: (await group()).lastAt! }]);

	beforeAll(async () => {
		await chat('hike', [[9, false, 'Sounds good']], 'group');
		// One of its members is a contact who never needs a reply, with a chat of their own.
		await chat('pat', [[10, false, 'hello']]);
		await db
			.insert(person)
			.values({ ownerId: owner, id: 'pat', data: { name: { given: 'Pat' }, noReplies: true } });
		await db.insert(channelIdentity).values({
			ownerId: owner,
			id: 'pat-sms',
			channel: 'SMS',
			handle: '+15555550199',
			normalised: '+15555550199',
			contactId: 'pat',
			confirmed: true
		});
		await db.insert(participant).values(
			['hike', 'pat'].map((conversationId) => ({
				ownerId: owner,
				conversationId,
				identityId: 'pat-sms'
			}))
		);
	});

	it('waits when someone else spoke last, whatever a member is set to', async () => {
		expect((await group()).unanswered).toBe(true);
		expect(await listed()).toBe(true);
	});

	it('is not answered by writing to one member', async () => {
		await say('pat-reply', 'pat', 8, true, 'hi Pat');
		expect((await group()).unanswered).toBe(true);
		expect(await listed()).toBe(true);
	});

	it('stops waiting when you say no reply is needed, until something newer', async () => {
		await skip();
		expect((await group()).unanswered).toBe(false);
		expect(await listed()).toBe(false);
		await say('hike-new', 'hike', 5, false, 'Who is driving?');
		expect((await group()).unanswered).toBe(true);
		expect(await listed()).toBe(true);
	});

	it('stops waiting once you write in it', async () => {
		await say('hike-mine', 'hike', 4, true, 'I can');
		expect((await group()).unanswered).toBe(false);
		expect(await listed()).toBe(false);
	});

	it('can be marked as needing a reply', async () => {
		await mark(db, owner, 'needsReply', [{ id: 'hike', at: (await group()).lastAt! }]);
		expect((await group()).flagged).toBe(true);
		expect(await listed()).toBe(true);
	});
});

describe('a switched-off channel', () => {
	const asked = async () => {
		const page = await ask(false);
		return page.rows.find((r) => r.conversation.id === 'paused-chat')!.conversation.unanswered;
	};
	const waitingIds = async () => (await ask(true)).rows.map((r) => r.conversation.id);

	it('does not wait while it is off, and waits again once it is on', async () => {
		await db.insert(conversation).values({
			ownerId: owner,
			id: 'paused-chat',
			accountId: 'x',
			chatId: '!paused:pretend',
			channel: 'WhatsApp',
			kind: 'direct'
		});
		await db.insert(message).values({
			ownerId: owner,
			conversationId: 'paused-chat',
			id: 'p-0',
			at: hoursAgo(2),
			fromMe: false,
			text: 'Are you free tonight?'
		});
		await summarise(db, owner, 'paused-chat');
		expect(await waitingIds()).toContain('paused-chat');
		expect(await asked()).toBe(true);

		await setChannel(db, owner, 'WhatsApp', false);
		expect(await waitingIds()).not.toContain('paused-chat');
		expect(await asked()).toBe(false);
		// Other channels go on waiting.
		expect(await waitingIds()).toContain('tonight');

		await setChannel(db, owner, 'WhatsApp', true);
		expect(await waitingIds()).toContain('paused-chat');
		expect(await asked()).toBe(true);
	});
});

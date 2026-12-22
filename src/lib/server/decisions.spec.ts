/** The record of what you said needs a reply, on made-up chats. */
import { asc, eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/index.ts';
import { conversation, message, replyDecision } from './db/schema.ts';
import { mark, restoreMarks, setNoReplies, summarise, tidy } from './messages.ts';
import { ensureUser, save } from './records.ts';

const owner = 'me';
const at = new Date('2026-01-05T18:00:00Z');
let db: Db;

const rows = () => db.select().from(replyDecision).orderBy(asc(replyDecision.id));

async function chat(id: string, text: string) {
	await db.insert(conversation).values({
		ownerId: owner,
		id,
		accountId: 'x',
		chatId: `!${id}`,
		channel: 'SMS',
		kind: 'direct'
	});
	await db.insert(message).values({ ownerId: owner, conversationId: id, id: `${id}-1`, at, text });
	await summarise(db, owner, id);
}

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'Me', email: 'me@example.com' });
	await chat('lunch', 'Lunch tomorrow?');
	await chat('code', 'Your verification code is 1234');
});

beforeEach(async () => {
	await db.delete(replyDecision);
	await db.update(conversation).set({ noReplyAt: null, needsReplyAt: null, noReplies: false });
});

describe('what you decide about replies', () => {
	it('keeps each mark with what was showing before it', async () => {
		await mark(db, owner, 'noReply', [{ id: 'lunch', at }]);
		await mark(db, owner, 'needsReply', [{ id: 'code', at }]);
		await mark(db, owner, 'read', [{ id: 'lunch', at }]);
		expect(await rows()).toMatchObject([
			{
				action: 'noReply',
				how: 'tap',
				conversationId: 'lunch',
				messageAt: at,
				channel: 'SMS',
				kind: 'direct',
				saved: false,
				showedWaiting: true,
				automated: false,
				rules: 2,
				undoneAt: null
			},
			{ action: 'needsReply', conversationId: 'code', showedWaiting: false, automated: true }
		]);
	});

	it('does not count a mark you undid', async () => {
		const before = await mark(db, owner, 'noReply', [{ id: 'lunch', at }]);
		await restoreMarks(db, owner, before);
		expect((await rows())[0].undoneAt).toBeInstanceOf(Date);
	});

	it('tells a tidy of old chats apart', async () => {
		await tidy(db, owner, 'noReply', 7);
		expect(await rows()).toMatchObject([{ how: 'bulk', conversationId: 'lunch' }]);
	});

	it('keeps "never" for a sender, until you take it back', async () => {
		await setNoReplies(db, owner, 'lunch', true);
		await setNoReplies(db, owner, 'lunch', false);
		await setNoReplies(db, owner, 'code', false, true);
		expect(await rows()).toMatchObject([
			{ action: 'never', conversationId: 'lunch', showedWaiting: true },
			{ action: 'expect', conversationId: 'code', showedWaiting: false }
		]);
		expect((await rows())[0].undoneAt).toBeInstanceOf(Date);
		await db.update(conversation).set({ expectReplies: false }).where(eq(conversation.id, 'code'));
	});

	it('notices "never" set on a contact, and nothing else about them', async () => {
		const empty = { phones: [], emails: [], addresses: [], organizations: [], urls: [] };
		const who = {
			...empty,
			id: 'alex',
			name: { given: 'Alex' },
			labels: [],
			tier: 'Friend',
			about: '',
			identities: [],
			notes: []
		};
		const put = async (version: number, extra: object = {}) => {
			const record = { ...who, ...extra };
			expect(await save(db, owner, [{ kind: 'person', version, record }])).toMatchObject([
				{ ok: true }
			]);
		};

		await put(0);
		await put(1, { nickname: 'Al' });
		expect(await rows()).toEqual([]);
		await put(2, { noReplies: true });
		expect(await rows()).toMatchObject([{ action: 'never', contactId: 'alex', saved: true }]);
		await put(3);
		expect((await rows())[0].undoneAt).toBeInstanceOf(Date);
	});
});

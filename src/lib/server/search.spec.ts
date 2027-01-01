/** The Messages search: which chats it finds and in what order, on made-up chats. */
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/index.ts';
import { channelIdentity, conversation, message, participant, person } from './db/schema.ts';
import { inbox } from './messages.ts';
import { ensureUser } from './records.ts';

const owner = 'me';
let db: Db;
let age = 0;

/** Each chat made is older than the one before. */
async function chat(id: string, members: string[], said: string, title = '') {
	const at = new Date(Date.now() - ++age * 3_600_000);
	const kind = members.length > 1 ? 'group' : 'direct';
	await db.insert(conversation).values({
		ownerId: owner,
		id,
		accountId: 'x',
		chatId: `!${id}:pretend`,
		channel: 'SMS',
		kind,
		title,
		lastMessageAt: at,
		lastText: said,
		lastFromMe: true
	});
	await db.insert(message).values({
		ownerId: owner,
		conversationId: id,
		id: `${id}-0`,
		at,
		fromMe: true,
		text: said
	});
	for (const name of members) {
		const identityId = `${id}-${name}`;
		await db.insert(channelIdentity).values({
			ownerId: owner,
			id: identityId,
			channel: 'SMS',
			normalised: identityId,
			handle: '+15555550100',
			name
		});
		await db.insert(participant).values({ ownerId: owner, conversationId: id, identityId });
	}
}

const search = async (text: string, more = {}) =>
	inbox(db, owner, {
		kind: 'all',
		channel: 'all',
		unread: false,
		unanswered: false,
		search: text,
		...more
	});
const found = async (text: string) => (await search(text)).rows.map((r) => r.conversation.id);

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'Me', email: 'me@example.com' });
	// Newest first.
	await chat('mention', ['Priya Shah'], 'Ask Michael about planning');
	await chat('crew', ['Michael Chen', 'Sam Ruiz'], 'See you there', 'Weekend');
	await chat('partial', ['Michaela Diaz'], 'Thanks');
	await chat('titled', ['Sam Ruiz', 'Priya Shah'], 'Booked', 'Michael’s party');
	await chat('person', ['Michael Chen'], 'Sounds good');
	await chat('trio', ['Nadia Kim', 'Theo Stone', 'Theo Lowe'], 'Yes?', 'Nadia, Theo & Theo');
});

describe('searching messages', () => {
	it('puts the person first, then groups, then what only mentions them', async () => {
		expect(await found('michael')).toEqual(['person', 'partial', 'titled', 'crew', 'mention']);
	});

	it('shows the newest message for a name, and the matching one otherwise', async () => {
		const { rows } = await search('michael');
		expect(rows[0].message.text).toBe('Sounds good');
		expect(rows.at(-1)!.message.text).toBe('Ask Michael about planning');
	});

	it('takes words in any order, from names or title', async () => {
		for (const typed of ['Theo & nad', 'theo theo nad', 'Nadia & Theo', 'lowe, stone'])
			expect(await found(typed), typed).toEqual(['trio']);
		expect(await found('nad nobody')).toEqual([]);
	});

	it('takes some words from the names and the rest from a message', async () => {
		expect(await found('michael booked')).toEqual(['titled']);
		expect(await found('priya planning')).toEqual(['mention']);
		const [row] = (await search('chen sounds')).rows;
		expect(row.conversation.id).toBe('person');
		expect(row.message.text).toBe('Sounds good');
		// Some of it in the names ranks above only saying it.
		expect((await search('michael thanks')).rows[0].rank).toBe(6);
		expect((await search('michael planning')).rows[0].rank).toBe(7);
	});

	it('forgives a slip in a name, but not in a message', async () => {
		// Everyone called Michael, and not the chat that only says it.
		expect(await found('micheal')).toEqual(['person', 'titled', 'crew']);
		expect(await found('nadja')).toEqual(['trio']);
		expect(await found('planing')).toEqual([]);
		expect(await found('micheal sounds')).toEqual(['person']);
	});

	it('matches from the start of a word', async () => {
		expect(await found('ann')).toEqual([]);
		expect(await found('plan')).toEqual(['mention']);
		expect(await found('5550100')).toHaveLength(6);
	});

	it('pages through ranked results without skipping or repeating', async () => {
		const seen: string[] = [];
		let page = await search('michael', { limit: 2 });
		for (;;) {
			seen.push(...page.rows.map((r) => r.conversation.id));
			const last = page.rows.at(-1)!;
			if (!page.more) break;
			const { lastAt: at, id } = last.conversation;
			page = await search('michael', { limit: 2, before: { at: at!, id, rank: last.rank } });
		}
		expect(seen).toEqual(await found('michael'));
	});
});

describe('accents and phone numbers', () => {
	/** A direct chat that says nothing of use, and a contact for it when one is given. */
	async function reachable(id: string, name: string, handle: string, phones?: string[]) {
		await chat(id, [name], 'ok');
		if (phones) {
			await db.insert(person).values({
				ownerId: owner,
				id,
				data: { name: { given: name }, phones: phones.map((value) => ({ value })) }
			} as typeof person.$inferInsert);
		}
		await db
			.update(channelIdentity)
			.set({ handle, ...(phones && { contactId: id, confirmed: true }) })
			.where(eq(channelIdentity.id, `${id}-${name}`));
	}

	beforeAll(async () => {
		await reachable('soren', 'Søren Ågren', '+15555550111');
		await reachable('voice', 'Nameless', '+12025550186');
		await reachable('saved', 'Kit', 'kit.example', ['(212) 555-0142']);
		await chat('wrote', ['Lee Park'], 'Ring (415) 555-0199 at the café');
	});

	it('finds an accented name typed without accents', async () => {
		for (const typed of ['Soren', 'agren', 'søren']) expect(await found(typed)).toEqual(['soren']);
		expect(await found('cafe')).toEqual(['wrote']);
	});

	it('finds a number however it is typed', async () => {
		for (const typed of ['(202) 555-0186', '202-555-0186', '555-0186', '0186', '+12025550186'])
			expect(await found(typed), typed).toEqual(['voice']);
	});

	it('finds a number in a message, and one saved on the contact', async () => {
		expect(await found('+14155550199')).toEqual(['wrote']);
		expect(await found('212.555.0142')).toEqual(['saved']);
		expect((await search('4155550199')).rows[0].message.text).toContain('café');
	});
});

import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { emptyContact, splitName } from '../../contact.ts';
import type { Person } from '../../types.ts';
import { openDb, type Db } from '../db/index.ts';
import { channelIdentity, conversation, message, participant } from '../db/schema.ts';
import { ensureUser, save } from '../records.ts';
import { buildExamples, coverage, readChats, type Source } from './dataset.ts';
import { labelOf, timing } from './labels.ts';

beforeAll(() => setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' }));

/** Noon in New York, plus some hours. */
const at = (hours: number) => new Date(Date.parse('2026-06-01T16:00:00Z') + hours * 3_600_000);
const AS_OF = at(24 * 60);

const source = (id: string, said: [number, 'me' | 'them', string][], more = {}): Source => ({
	id,
	channel: 'Google Voice',
	sender: '+13035550100',
	needsReplyAt: null,
	noReplies: false,
	messages: said.map(([hours, who, text]) => ({ at: at(hours), fromMe: who === 'me', text })),
	...more
});

describe('labels', () => {
	it('uses the limits', () => {
		expect([0.5, 5, 100, 200].map((h) => labelOf(at(0), h * 3600))).toEqual([
			'now',
			'day',
			'week',
			'none'
		]);
		expect(labelOf(at(0), null)).toBe('none');
	});

	it('starts the clock at 7 am for a message in the night', () => {
		// 11 pm in New York, answered at 7:30 the next morning.
		expect(labelOf(at(11), 8.5 * 3600)).toBe('now');
		// 2 am, answered at 9 am: two hours after seven.
		expect(labelOf(at(14), 7 * 3600)).toBe('day');
		// Answered before seven.
		expect(labelOf(at(14), 600)).toBe('now');
	});

	it('takes your flag over the timing, and notes a late reply', () => {
		const example = { at: at(0).toISOString(), delaySeconds: 30 * 86_400, flagged: false };
		expect(timing(example)).toMatchObject({ needsReply: false, late: true });
		expect(timing({ ...example, flagged: true })).toMatchObject({
			needsReply: true,
			soon: undefined
		});
	});
});

describe('data set', () => {
	it("records what the app's own rules would have said", () => {
		const said = (chat: Source) => buildExamples([chat], AS_OF).examples.map((e) => e.appSaysReply);
		// A question waits, and so does a closing "thanks". A muted chat does not.
		expect(said(source('q', [[0, 'them', 'lunch tomorrow?']]))).toEqual([true]);
		expect(said(source('s', [[0, 'them', 'thanks!']]))).toEqual([true]);
		expect(said(source('m', [[0, 'them', 'lunch tomorrow?']], { noReplies: true }))).toEqual([
			false
		]);
		// An automated sender, unless you ever wrote there.
		const code = 'Your order will be ready in ten minutes at the counter';
		expect(said(source('c', [[0, 'them', code]]))).toEqual([false]);
		expect(
			said(
				source('w', [
					[0, 'them', 'who is this?'],
					[1, 'me', 'hi'],
					[30, 'them', code]
				])
			)[1]
		).toBe(true);
	});

	it('records the delay, your flag and your reaction', () => {
		const chat = source(
			'a',
			[
				[0, 'them', 'lunch?'],
				[2, 'me', 'yes'],
				[24, 'them', 'photo from the day']
			],
			{ needsReplyAt: at(24) }
		);
		chat.messages.push({ at: at(25), fromMe: true, text: '❤️', reaction: true });
		const { examples } = buildExamples([chat], AS_OF);
		expect(examples.map((e) => [e.delaySeconds, e.flagged, e.iReacted])).toEqual([
			[7200, false, false],
			[null, true, true]
		]);
		expect(examples.map((e) => [e.personRate, e.personBursts])).toEqual([
			[null, 0],
			[1, 1]
		]);
		expect(new Set(examples.map((e) => e.person)).size).toBe(1);
	});

	it('says why a burst was left out', () => {
		const { examples, left } = buildExamples(
			[
				source('calls', [[0, 'them', 'Missed voice call']]),
				source('new', [[24 * 59, 'them', 'hi']]),
				source('code', [[0, 'them', 'Your order shipped']], { sender: '262966' }),
				source('bot', [[0, 'them', 'Your verification code is 1234']]),
				source('empty', [[0, 'them', '']])
			],
			AS_OF
		);
		expect(examples).toEqual([]);
		expect(left).toMatchObject({
			'only a call': 1,
			'newer than 3 weeks': 1,
			'short code': 1,
			'automated sender': 1,
			'nothing to read': 1
		});
	});

	it('notices a reaction left on their message', () => {
		const chat = source('react', [[0, 'them', 'made it home']]);
		chat.messages[0].reactions = ['👍'];
		expect(buildExamples([chat], AS_OF).examples[0]).toMatchObject({
			iReacted: true,
			delaySeconds: null
		});
	});

	it('treats a reaction written out as text like any reaction', () => {
		const chat = source('tapback', [
			[0, 'them', 'made it home'],
			[1, 'me', 'Reacted 😊 to “made it home”'],
			[48, 'me', 'sleep well'],
			[49, 'them', 'Loved “sleep well”'],
			[72, 'them', 'Liked the film?']
		]);
		const { examples, left } = buildExamples([chat], AS_OF);
		// My reaction is not the reply; my words two days later are. Theirs waits for nothing.
		expect(examples.map((e) => [e.state.message.texts, e.delaySeconds, e.iReacted])).toEqual([
			[['made it home'], 48 * 3600, true],
			[['Liked the film?'], null, false]
		]);
		expect(left['only a reaction']).toBe(1);
		expect(coverage([chat])['reaction lines']).toBe(2);
	});

	it('counts how much history there is', () => {
		const counted = coverage([
			source('none', []),
			source('mine', [[0, 'me', 'hello']]),
			source('theirs', [[0, 'them', 'hi']])
		]);
		expect(counted).toMatchObject({
			'chats with nothing stored': 1,
			'chats with nothing from them': 1,
			'chats with something from them': 1,
			'messages stored': 2,
			'of those, yours': 1
		});
	});

	it('keeps a short code you have written to', () => {
		const chat = source(
			'vote',
			[
				[0, 'me', 'JOIN'],
				[1, 'them', 'Welcome']
			],
			{ sender: '262966' }
		);
		expect(buildExamples([chat], AS_OF).examples).toHaveLength(1);
	});
});

describe('reading the database', () => {
	let db: Db;
	const owner = 'me';
	const robin: Person = {
		...emptyContact(),
		id: 'robin',
		name: splitName('Robin Example'),
		tier: 'Friend',
		about: '',
		identities: [],
		notes: []
	};

	beforeAll(async () => {
		db = await openDb({});
		await ensureUser(db, { id: owner, name: 'Me', email: 'me@example.com' });
		await save(db, owner, [{ kind: 'person', version: 0, record: robin }]);
		const chats = [
			{ id: 'sms', channel: 'Google Voice', kind: 'direct' as const },
			{ id: 'wa', channel: 'WhatsApp', kind: 'direct' as const },
			{ id: 'club', channel: 'WhatsApp', kind: 'group' as const }
		];
		for (const c of chats) {
			await db
				.insert(conversation)
				.values({ ownerId: owner, accountId: 'x', chatId: `!${c.id}:pretend`, ...c });
			const identity = `i-${c.id}`;
			await db.insert(channelIdentity).values({
				ownerId: owner,
				id: identity,
				channel: c.channel,
				handle: `+1303555010${c.id.length}`,
				normalised: identity,
				contactId: 'robin',
				confirmed: true
			});
			await db
				.insert(participant)
				.values({ ownerId: owner, conversationId: c.id, identityId: identity });
		}
		const row = (conversationId: string, id: string, hours: number, fromMe: boolean) => ({
			ownerId: owner,
			conversationId,
			id,
			at: at(hours),
			fromMe,
			text: `made up ${id}`
		});
		await db
			.insert(message)
			.values([
				row('sms', 'one', 0, false),
				row('wa', 'two', 3, true),
				row('club', 'three', 1, true),
				row('wa', 'four', 24 * 30, false)
			]);
	});

	it('counts a reply on their other chat, and leaves groups out', async () => {
		const { chats, groups, asOf } = await readChats(db);
		expect(groups).toBe(1);
		expect(asOf).toEqual(at(24 * 30));
		const { examples } = buildExamples(chats, asOf);
		expect(examples).toHaveLength(1);
		expect(examples[0]).toMatchObject({ delaySeconds: 3 * 3600, saved: true });
		expect(JSON.stringify(examples)).not.toMatch(/\+1303|!sms|pretend/);
	});
});

import { and, eq, sql } from 'drizzle-orm';
import { beeperReader, messageOf } from '../backend/beeper.ts';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { emptyContact, splitName } from '../../contact.ts';
import { inboxQuery, NO_FILTER } from '../../inbox.ts';
import type { Person } from '../../types.ts';
import { openDb, type Db } from '../db/index.ts';
import { channelIdentity, conversation, ingestState, message } from '../db/schema.ts';
import {
	chat,
	inbox,
	lastContact,
	mark,
	markSeen,
	markWrittenReactions,
	restoreMarks,
	setNoReplies,
	summarise,
	tidy,
	tidyCounts
} from '../messages.ts';
import { ensureUser, load, save } from '../records.ts';
import {
	beeperApi,
	BeeperError,
	type BeeperChat,
	type BeeperMessage,
	type BeeperUser
} from './api.ts';
import { conversationId, ingest, reacts } from './ingest.ts';
import {
	addContact,
	answerLink,
	findChats,
	linkCounts,
	linkedTo,
	linkHandles,
	rematch,
	unlink
} from './link.ts';
import { gvAccount, gvChat, history, settle, standin, type Pretend } from './standin.ts';

const NOW = new Date('2026-12-07T18:00:00Z');
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const query = inboxQuery(NO_FILTER, [], []);

let db: Db;
let owner = 0;
let me = '';

beforeAll(async () => {
	db = await openDb({});
	// Bare numbers below are North American.
	setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });
});

beforeEach(async () => {
	me = `owner-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

const alex = gvChat('15555550101', 'Alex R', { unreadCount: 2 });
const stranger = gvChat('15555550999', '+1 555 555 0999');
const old = gvChat('15555550777', 'Old Friend');

function pretend(): Pretend {
	return settle({
		accounts: [gvAccount, { accountID: 'other', network: 'Beeper' }],
		chats: structuredClone([
			alex,
			stranger,
			old,
			{ id: '!own:pretend', accountID: 'other', type: 'single' as const }
		]),
		messages: {
			// One a week: some of Alex's are over a year old.
			[alex.id]: history(alex, 70, ago(1), 7 * DAY),
			[stranger.id]: history(stranger, 2, ago(3)),
			[old.id]: history(old, 5, ago(500))
		}
	});
}

const run = (data: Pretend, at = NOW, extra = {}) => {
	const fake = standin(data);
	return ingest(db, me, beeperReader(fake.api), { now: () => at, pause: 0, ...extra }).then(
		(report) => ({
			report,
			asked: fake.asked
		})
	);
};

const stored = (chatId: string) =>
	db
		.select()
		.from(message)
		.where(and(eq(message.ownerId, me), eq(message.conversationId, conversationId('gv', chatId))))
		.orderBy(message.at);

const row = async (chatId: string) =>
	(
		await db
			.select()
			.from(conversation)
			.where(and(eq(conversation.ownerId, me), eq(conversation.id, conversationId('gv', chatId))))
	)[0];

const contact = (id: string, name: string, phones: string[] = []): Person => ({
	...emptyContact(),
	id,
	name: splitName(name),
	phones: phones.map((value) => ({ value })),
	tier: 'Friend',
	about: '',
	identities: [],
	notes: []
});

const addContacts = (...people: Person[]) =>
	save(
		db,
		me,
		people.map((record) => ({ kind: 'person' as const, version: 0, record }))
	);

describe('ingest', () => {
	it('stores the last 12 months of the networks it reads', async () => {
		await run(pretend());
		const kept = await stored(alex.id);
		// Weekly messages from yesterday back to a year ago.
		expect(kept).toHaveLength(53);
		expect(kept.every((m) => m.at >= ago(365))).toBe(true);
		const all = await db.select().from(conversation).where(eq(conversation.ownerId, me));
		expect(all.map((c) => c.channel)).toEqual(['Google Voice', 'Google Voice', 'Google Voice']);
	});

	it('keeps only the date of last contact for a chat quiet for over a year', async () => {
		await run(pretend());
		expect(await stored(old.id)).toHaveLength(0);
		expect((await row(old.id)).lastMessageAt).toEqual(ago(500));
		const page = await inbox(db, me, query);
		expect(page.rows.at(-1)).toMatchObject({ dateOnly: true, conversation: { unanswered: false } });
	});

	it('reads every network, and takes a number only where it is safe', async () => {
		const networks = ['WhatsApp', 'Instagram', 'Facebook', 'Telegram'];
		const direct = (account: string, who: Partial<BeeperUser>): BeeperChat => ({
			id: `!${account}:pretend`,
			accountID: account,
			type: 'single',
			participants: { items: [{ id: `@x_15555550123:${account}`, ...who }] }
		});
		const chats = [
			direct('WhatsApp', { fullName: '+1 555 555 0101' }),
			direct('Instagram', { fullName: 'Pretend Person', username: '@Pretend.Person' }),
			direct('Facebook', { fullName: 'Pretend Person' }),
			direct('Telegram', { fullName: '+1 555 555 0102' })
		];
		await addContacts(contact('alex', 'Alex Rivera', ['+1 555 555 0101']));
		await run(
			settle({
				accounts: networks.map((network) => ({ accountID: network, network })),
				chats,
				messages: Object.fromEntries(chats.map((c) => [c.id, history(c, 2, ago(1))]))
			})
		);
		const found = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, me));
		expect(Object.fromEntries(found.map((i) => [i.channel, i.normalised]))).toEqual({
			WhatsApp: '+15555550101',
			Instagram: 'pretend.person',
			Messenger: 'id:@x_15555550123:Facebook',
			Telegram: 'id:@x_15555550123:Telegram'
		});
		expect(found.filter((i) => i.confirmed)).toMatchObject([{ contactId: 'alex' }]);
		expect((await inbox(db, me, query)).channels.sort()).toEqual([
			'Instagram',
			'Messenger',
			'Telegram',
			'WhatsApp'
		]);
	});

	it('stores nothing twice when run again', async () => {
		const data = pretend();
		await run(data);
		const before = await db.select().from(message).where(eq(message.ownerId, me));
		await run(data);
		await run(data, new Date(NOW.getTime() + 2 * DAY));
		const after = await db.select().from(message).where(eq(message.ownerId, me));
		expect(after).toHaveLength(before.length);
		const people = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, me));
		expect(people).toHaveLength(3);
	});

	it('picks up everything newer than the place reached, across pages', async () => {
		const data = pretend();
		await run(data);
		const more = history(alex, 45, NOW, 60_000).map((m, i) => ({
			...m,
			id: `new-${i}`,
			sortKey: `9${m.sortKey}`
		}));
		data.messages[alex.id].push(...more);
		settle(data);
		await run(data);
		expect(await stored(alex.id)).toHaveLength(53 + 45);
		expect((await row(alex.id)).lastMessageAt).toEqual(NOW);
	});

	it('backfills slowly and carries on where it stopped', async () => {
		const data = pretend();
		await run(data, NOW, { backfillPages: 0 });
		expect(await stored(alex.id)).toHaveLength(20);
		const newest = await row(alex.id);
		await run(data, NOW, { backfillPages: 1 });
		expect(await stored(alex.id)).toHaveLength(40);
		await run(data);
		expect(await stored(alex.id)).toHaveLength(53);
		// Older messages never change the conversation's state.
		expect(await row(alex.id)).toMatchObject({
			lastMessageAt: newest.lastMessageAt,
			lastText: newest.lastText,
			unreadCount: 2
		});
	});

	it('asks again later when Beeper had no older messages yet', async () => {
		const data = pretend();
		const all = data.messages[alex.id];
		data.messages[alex.id] = all.slice(-10);
		await run(data);
		expect(await stored(alex.id)).toHaveLength(10);
		// Beeper's own copy grows, with nothing new in the chat.
		data.messages[alex.id] = all;
		await run(data, new Date(NOW.getTime() + 2 * DAY));
		expect((await stored(alex.id)).length).toBeGreaterThanOrEqual(52);
	});

	it('keeps the text of a deleted message behind a marker', async () => {
		const data = pretend();
		await run(data);
		const last = data.messages[alex.id].at(-1)!;
		const words = last.text;
		Object.assign(last, { text: '', isDeleted: true });
		await run(data);
		const kept = (await stored(alex.id)).at(-1)!;
		expect(kept).toMatchObject({ text: words, deleted: true });
		expect((await row(alex.id)).lastDeleted).toBe(true);
		// A placeholder from the network does not replace it either.
		Object.assign(last, { text: 'This message was deleted' });
		await run(data);
		expect((await stored(alex.id)).at(-1)!.text).toBe(words);
	});

	it('keeps the name from their own chat over a shorter one in a group', async () => {
		const data = pretend();
		const other = alex.participants!.items![1];
		data.chats.push({
			id: '!group:pretend',
			accountID: 'gv',
			type: 'group',
			participants: { items: [{ id: other.id, fullName: 'Al' }] }
		});
		await run(data);
		const [identity] = await db
			.select()
			.from(channelIdentity)
			.where(and(eq(channelIdentity.ownerId, me), eq(channelIdentity.normalised, '+15555550101')));
		expect(identity.name).toBe('Alex R');
	});

	it('takes an edit', async () => {
		const data = pretend();
		await run(data);
		Object.assign(data.messages[alex.id].at(-1)!, {
			text: 'Changed',
			editedTimestamp: NOW.toISOString()
		});
		await run(data);
		expect((await stored(alex.id)).at(-1)).toMatchObject({ text: 'Changed', edited: true });
	});

	it('notes a chat that fails and carries on with the rest', async () => {
		const fake = standin(pretend());
		const messages = fake.api.messages;
		fake.api.messages = (id, cursor) => {
			if (id === alex.id) throw new BeeperError('Beeper answered 500.');
			return messages(id, cursor);
		};
		const report = await ingest(db, me, beeperReader(fake.api), { now: () => NOW, pause: 0 });
		expect(report.failed).toBe(1);
		expect(await stored(stranger.id)).toHaveLength(2);
		const [state] = await db
			.select()
			.from(ingestState)
			.where(
				and(
					eq(ingestState.ownerId, me),
					eq(ingestState.conversationId, conversationId('gv', alex.id))
				)
			);
		expect(state.lastError).toBe('Beeper answered 500.');
		await run(pretend());
		expect(await stored(alex.id)).toHaveLength(53);
	});

	it('only ever reads, and stops at a refused token', async () => {
		const server = standin(pretend()).serve(0, 'made-up-token');
		await once(server, 'listening');
		const { port } = server.address() as AddressInfo;
		const methods: string[] = [];
		server.on('request', (request) => methods.push(request.method!));
		await ingest(db, me, beeperReader(beeperApi('made-up-token', port)), {
			now: () => NOW,
			pause: 0
		});
		expect(new Set(methods)).toEqual(new Set(['GET']));
		await expect(ingest(db, me, beeperReader(beeperApi('wrong', port)))).rejects.toThrow('token');
		server.close();
	});
});

describe('linking handles to contacts', () => {
	const identity = async (number: string) =>
		(
			await db
				.select()
				.from(channelIdentity)
				.where(and(eq(channelIdentity.ownerId, me), eq(channelIdentity.normalised, `+${number}`)))
		)[0];
	const person = async (id: string) => (await load(db, me)).people.find((p) => p.id === id)!;

	it('links an exact number by itself and puts the channel on the contact', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['(555) 555-0101']));
		await run(pretend());
		await linkHandles(db, me);
		await linkHandles(db, me);
		expect(await identity('15555550101')).toMatchObject({ contactId: 'alex', confirmed: true });
		expect((await person('alex')).identities).toMatchObject([
			{ channel: 'Google Voice', handle: '+15555550101', preferred: true, confirmed: true }
		]);
		expect((await person('alex')).phones).toHaveLength(1);
		// A stranger does not become a contact.
		expect((await load(db, me)).people).toHaveLength(1);
		expect(await identity('15555550999')).toMatchObject({ contactId: null });
		expect((await lastContact(db, me)).alex).toEqual(ago(1));
	});

	it('links what it has when Beeper stops halfway, or is closed', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['+1 555 555 0101']));
		const fake = standin(pretend());
		const closed = () => Promise.reject(new BeeperError('Beeper did not answer.', true));
		const stops = {
			...fake.api,
			messages: (id: string, cursor?: string) =>
				id === alex.id ? fake.api.messages(id, cursor) : closed()
		};
		await expect(ingest(db, me, beeperReader(stops), { now: () => NOW, pause: 0 })).rejects.toThrow(
			'answer'
		);
		expect(await identity('15555550101')).toMatchObject({ contactId: 'alex', confirmed: true });

		await addContacts(contact('later', 'Someone Added', ['+1 555 555 0999']));
		await expect(ingest(db, me, beeperReader({ ...fake.api, accounts: closed }))).rejects.toThrow(
			'answer'
		);
		// The stranger's chat was seen before Beeper closed, so a new contact still finds it.
		expect(await identity('15555550999')).toMatchObject({ contactId: 'later' });
		expect(await linkCounts(db, me)).toMatchObject({ linked: 2, contactsWithPhone: 2 });
	});

	it('waits for you on a name alone, and a yes adds the number', async () => {
		await addContacts(contact('friend', 'Old Friend'));
		await run(pretend());
		await linkHandles(db, me);
		const found = await identity('15555550777');
		expect(found).toMatchObject({ contactId: null, candidates: ['friend'] });
		await answerLink(db, me, { identityId: found.id, personId: 'friend', yes: true });
		expect(await identity('15555550777')).toMatchObject({ contactId: 'friend', confirmed: true });
		expect((await person('friend')).phones).toEqual([
			{ value: '+15555550777', type: 'Google Voice' }
		]);
	});

	it('adds a sender as a contact only when you ask, with the number', async () => {
		await run(pretend());
		await linkHandles(db, me);
		const { id } = await identity('15555550999');
		expect(await addContact(db, me, { identityId: id, name: 'New Neighbour' })).toBe(true);
		// Asking twice does not add them twice.
		expect(await addContact(db, me, { identityId: id, name: 'New Neighbour' })).toBe(false);
		await linkHandles(db, me);
		const { people } = await load(db, me);
		expect(people).toMatchObject([
			{
				name: { given: 'New', family: 'Neighbour' },
				phones: [{ value: '+15555550999', type: 'Google Voice' }],
				identities: [{ channel: 'Google Voice', handle: '+15555550999' }]
			}
		]);
		expect(await identity('15555550999')).toMatchObject({
			contactId: people[0].id,
			confirmed: true
		});
	});

	it('does not suggest again after a no', async () => {
		await addContacts(contact('friend', 'Old Friend'));
		await run(pretend());
		await linkHandles(db, me);
		const { id } = await identity('15555550777');
		await answerLink(db, me, { identityId: id, personId: 'friend', yes: false });
		await linkHandles(db, me);
		expect(await identity('15555550777')).toMatchObject({ contactId: null, candidates: [] });
	});

	it('never redoes a link removed from the contact', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['+15555550101']));
		await run(pretend());
		await linkHandles(db, me);
		const { versions } = await load(db, me);
		await save(db, me, [
			{
				kind: 'person',
				version: versions['person:alex'],
				record: { ...(await person('alex')), identities: [] }
			}
		]);
		await linkHandles(db, me);
		await linkHandles(db, me);
		expect(await identity('15555550101')).toMatchObject({ contactId: null, rejected: ['alex'] });
		expect((await person('alex')).identities).toEqual([]);
	});
});

describe('choosing a chat to link from a profile', () => {
	const find = (personId: string, typed = '') => findChats(db, me, { personId, query: typed });
	const theirs = async (personId: string) =>
		(await load(db, me)).people.find((p) => p.id === personId)!;
	const change = async (personId: string, changes: Partial<Person>) => {
		const { versions } = await load(db, me);
		await save(db, me, [
			{
				kind: 'person',
				version: versions[`person:${personId}`],
				record: { ...(await theirs(personId)), ...changes }
			}
		]);
	};

	it('offers every chat not already theirs, and says whose a taken one is', async () => {
		await addContacts(
			contact('alex', 'Alex Rivera', ['+15555550101']),
			contact('friend', 'Old Friend')
		);
		await run(pretend());
		await linkHandles(db, me);

		const found = await find('friend');
		// Those the network calls by their name come first.
		expect(found[0]).toMatchObject({ name: 'Old Friend', handle: '+15555550777' });
		expect(found[0].contactId).toBeUndefined();
		expect(found.find((c) => c.handle === '+15555550101')).toMatchObject({ contactId: 'alex' });
		expect((await find('alex')).map((c) => c.handle)).not.toContain('+15555550101');
	});

	it('searches by name or number, however the number is spaced', async () => {
		await addContacts(contact('friend', 'Old Friend'));
		await run(pretend());
		expect((await find('friend', 'old fri')).map((c) => c.name)).toEqual(['Old Friend']);
		expect((await find('friend', '(555) 555-0999')).map((c) => c.handle)).toEqual(['+15555550999']);
		expect(await find('friend', '%')).toEqual([]);
		expect(await find('nobody', '')).toEqual([]);
		expect(await findChats(db, 'another-owner', { personId: 'friend', query: '' })).toEqual([]);
	});

	it('links a number you add straight away, and says which chat', async () => {
		await addContacts(contact('friend', 'Someone Else'));
		await run(pretend());
		await linkHandles(db, me);
		await change('friend', { phones: [{ value: '+15555550999' }] });

		expect(await rematch(db, me, 'friend')).toMatchObject({
			added: [{ handle: '+15555550999' }],
			changed: true
		});
		expect(await rematch(db, me, 'friend')).toEqual({ added: [], changed: false });
	});

	it('links again a chat you removed and then put back', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['+15555550101']));
		await run(pretend());
		await linkHandles(db, me);
		const { identities, phones } = await theirs('alex');

		await change('alex', { identities: [], phones: [] });
		await linkHandles(db, me);
		expect(await linkedTo(db, me, 'alex')).toEqual([]);

		await change('alex', { identities, phones });
		expect(await rematch(db, me, 'alex')).toMatchObject({ added: [{ handle: '+15555550101' }] });
	});
});

describe('linking by hand, on networks with no number', () => {
	const row = async (id: string) =>
		(
			await db
				.select()
				.from(channelIdentity)
				.where(and(eq(channelIdentity.ownerId, me), eq(channelIdentity.id, id)))
		)[0];
	const sender = (id: string, channel: string, handle: string, normalised: string) =>
		db
			.insert(channelIdentity)
			.values({ ownerId: me, id, channel, handle, normalised, name: 'Sammy O' });
	const sam = async () => (await load(db, me)).people.find((p) => p.id === 'sam')!;

	it('links someone with no username to a contact you chose, and can take it back', async () => {
		await addContacts(contact('sam', 'Sam Okafor'));
		await sender('fb', 'Messenger', 'Sammy O', 'id:@facebook_1:pretend');
		expect(await answerLink(db, me, { identityId: 'fb', personId: 'sam', yes: true })).toBe(true);
		expect(await linkedTo(db, me, 'sam')).toEqual([
			{ identityId: 'fb', channel: 'Messenger', name: 'Sammy O' }
		]);

		expect(await unlink(db, me, { identityId: 'fb', personId: 'sam' })).toBe(true);
		await linkHandles(db, me);
		expect(await linkedTo(db, me, 'sam')).toEqual([]);
		expect(await row('fb')).toMatchObject({ contactId: null, rejected: ['sam'] });
	});

	it('takes the username off the contact when unlinking, so it does not link back', async () => {
		await addContacts(contact('sam', 'Sam Okafor'));
		await sender('ig', 'Instagram', 'sammy.o', 'sammy.o');
		await answerLink(db, me, { identityId: 'ig', personId: 'sam', yes: true });
		expect((await sam()).identities).toMatchObject([{ handle: 'sammy.o' }]);
		await unlink(db, me, { identityId: 'ig', personId: 'sam' });
		await linkHandles(db, me);
		expect((await sam()).identities).toEqual([]);
		expect(await row('ig')).toMatchObject({ contactId: null, confirmed: false });

		// Undo is the same as saying yes again.
		await answerLink(db, me, { identityId: 'ig', personId: 'sam', yes: true });
		expect(await linkedTo(db, me, 'sam')).toMatchObject([{ handle: 'sammy.o' }]);
	});

	it('only unlinks from the contact it is linked to', async () => {
		await addContacts(contact('sam', 'Sam Okafor'));
		await sender('fb', 'Messenger', 'Sammy O', 'id:@facebook_2:pretend');
		await answerLink(db, me, { identityId: 'fb', personId: 'sam', yes: true });
		expect(await unlink(db, me, { identityId: 'fb', personId: 'someone-else' })).toBe(false);
		expect(await unlink(db, 'another-owner', { identityId: 'fb', personId: 'sam' })).toBe(false);
	});
});

describe('WhatsApp numbers from the contact list', () => {
	const wa: BeeperChat = {
		id: '!wa-sam:pretend',
		accountID: 'wa',
		type: 'single',
		title: 'Sammy',
		unreadCount: 0,
		participants: {
			items: [
				{ id: '@me:pretend', isSelf: true },
				{ id: '@whatsapp_lid-abc:pretend', fullName: 'Sammy' }
			]
		}
	};
	const listed = { id: '@whatsapp_lid-abc:pretend', phoneNumber: '+15555550123' };
	const data = (book: BeeperUser[]): Pretend =>
		settle({
			accounts: [{ accountID: 'wa', network: 'WhatsApp' }],
			chats: [structuredClone(wa)],
			messages: { [wa.id]: history(wa, 4, ago(2)) },
			contacts: { wa: book }
		});
	// Enough others that theirs is on a later page.
	const filler = Array.from({ length: 30 }, (_, i) => ({
		id: `@other-${i}:pretend`,
		phoneNumber: `+1555556${String(i).padStart(4, '0')}`
	}));
	const identities = () => db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, me));
	const sam = () => addContacts(contact('sam', 'Sam Okafor', ['+1 555 555 0123']));

	it('links by number, reading past the first page', async () => {
		await sam();
		const { asked } = await run(data([...filler, listed]));
		expect(asked.filter((a) => a.startsWith('contacts'))).toHaveLength(2);
		expect(await identities()).toMatchObject([
			{ normalised: '+15555550123', contactId: 'sam', confirmed: true }
		]);
	});

	it('gives a number to a sender already stored, without a second copy', async () => {
		await sam();
		await run(data([]));
		const [before] = await identities();
		expect(before).toMatchObject({ contactId: null });
		await run(data([listed]));
		await run(data([listed]));
		const after = await identities();
		expect(after).toMatchObject([{ id: before.id, normalised: '+15555550123', contactId: 'sam' }]);
		const rows = (await inbox(db, me, query)).rows;
		expect(rows[0].conversation).toMatchObject({ participantIds: ['sam'], unknown: [] });
	});

	it('joins a sender with one already known by that number, keeping a refusal', async () => {
		await addContacts(contact('friend', 'Sammy'));
		await run(data([]));
		const [before] = await identities();
		await answerLink(db, me, { identityId: before.id, personId: 'friend', yes: false });
		// The same number, already seen under a name that is the number.
		const known = data([listed]);
		known.chats.push({
			...structuredClone(wa),
			id: '!wa-num:pretend',
			participants: { items: [{ id: '@whatsapp_555:pretend', fullName: '+1 555 555 0123' }] }
		});
		await run({ ...known, contacts: { wa: [] } });
		expect(await identities()).toHaveLength(2);
		await run(known);
		expect(await identities()).toMatchObject([
			{ normalised: '+15555550123', rejected: ['friend'] }
		]);
		const senders = await db.select().from(message).where(eq(message.ownerId, me));
		const [only] = await identities();
		expect(senders.every((m) => m.fromMe || m.senderId === only.id)).toBe(true);
	});

	it('still reads messages when the list cannot be read', async () => {
		const fake = standin(data([listed]));
		const api = {
			...fake.api,
			contacts: () => Promise.reject(new BeeperError('Beeper answered 500.'))
		};
		const report = await ingest(db, me, beeperReader(api), { now: () => NOW, pause: 0 });
		expect(report).toMatchObject({ chats: 1, failed: 0 });
	});
});

describe('reading in parts', () => {
	async function many() {
		const chats = Array.from({ length: 120 }, (_, i) =>
			gvChat(`1555777${String(i).padStart(4, '0')}`, `Person ${i}`)
		);
		const messages = Object.fromEntries(chats.map((c, i) => [c.id, history(c, 2, ago(i / 100))]));
		messages[chats[0].id] = history(chats[0], 620, NOW, 60_000);
		messages[chats[7].id][0].text = 'Bring the 100% juice';
		await run(settle({ accounts: [gvAccount], chats, messages }));
		return chats;
	}

	it('gives the list 50 at a time, without repeats', async () => {
		await many();
		const first = await inbox(db, me, query);
		expect(first).toMatchObject({ total: 120, all: 120, more: true });
		const seen = [...first.rows];
		let page = first;
		while (page.more) {
			const last = page.rows.at(-1)!;
			page = await inbox(db, me, {
				...query,
				before: { at: last.message.at, id: last.conversation.id }
			});
			seen.push(...page.rows);
		}
		expect(new Set(seen.map((r) => r.conversation.id)).size).toBe(120);
	});

	it('filters and searches on the server', async () => {
		const chats = await many();
		const hit = await inbox(db, me, { ...query, search: '100% juice' });
		expect(hit.rows.map((r) => r.message.text)).toEqual(['Bring the 100% juice']);
		// Eleven by name, and one whose messages say the number the name does not have.
		const eleven = await inbox(db, me, { ...query, search: 'person 11' });
		expect(eleven.total).toBe(12);
		expect(eleven.rows.filter((r) => r.rank! < 6)).toHaveLength(11);
		expect((await inbox(db, me, { ...query, kind: 'group' })).total).toBe(0);
		expect((await inbox(db, me, { ...query, only: [] })).total).toBe(0);
		const id = conversationId('gv', chats[3].id);
		const open = await inbox(db, me, { ...query, search: 'nothing says this', open: id });
		expect(open.rows.map((r) => r.conversation.id)).toEqual([id]);
		expect(open.total).toBe(0);
	});

	it('gives a conversation 50 messages at a time, newest first', async () => {
		const chats = await many();
		const id = conversationId('gv', chats[0].id);
		await run(settle({ accounts: [gvAccount], chats, messages: {} }));
		const page = await chat(db, me, { conversation: id });
		expect(page.messages).toHaveLength(50);
		expect(page.older).toBe(true);
		const earlier = await chat(db, me, {
			conversation: id,
			before: { at: page.messages[0].at, id: page.messages[0].id }
		});
		expect(earlier.messages).toHaveLength(50);
		expect(earlier.messages.at(-1)!.at < page.messages[0].at).toBe(true);
	});

	it('marks read here until something newer arrives', async () => {
		const data = pretend();
		await run(data);
		const id = conversationId('gv', alex.id);
		const unread = async () => (await inbox(db, me, { ...query, unread: true })).total;
		expect(await unread()).toBe(1);
		await markSeen(db, me, [id]);
		await run(data);
		expect(await unread()).toBe(0);
		data.messages[alex.id].push({
			...data.messages[alex.id][0],
			id: 'later',
			sortKey: '99999999',
			timestamp: NOW.toISOString()
		});
		settle(data);
		await run(data);
		expect(await unread()).toBe(1);
	});

	it('stops waiting for a reply until something newer arrives, or for good', async () => {
		await run(pretend());
		const waiting = async () =>
			(await inbox(db, me, { ...query, unanswered: true })).rows.map((r) => r.conversation);
		const [first] = await waiting();
		const ids = async () => (await waiting()).map((c) => c.id);

		await mark(db, me, 'noReply', [{ id: first.id, at: first.lastAt! }]);
		expect(await ids()).not.toContain(first.id);
		// Something newer than what was dismissed waits again.
		const earlier = new Date(first.lastAt!.getTime() - 1);
		await mark(db, me, 'noReply', [{ id: first.id, at: earlier }]);
		expect(await ids()).toContain(first.id);

		await setNoReplies(db, me, first.id, true);
		await setNoReplies(db, 'someone-else', first.id, false);
		expect(await ids()).not.toContain(first.id);
	});

	it('marks several at once, even where no reply is expected, and puts them back', async () => {
		await run(pretend());
		const all = (await inbox(db, me, query)).rows.map((r) => r.conversation);
		const targets = all.map((c) => ({ id: c.id, at: c.lastAt! }));
		const count = async (which: 'unread' | 'unanswered') =>
			(await inbox(db, me, { ...query, [which]: true })).total;
		const was = [await count('unread'), await count('unanswered')];
		await setNoReplies(db, me, all[0].id, true);

		const before = await mark(db, me, 'needsReply', targets);
		expect(await count('unanswered')).toBe(all.length);
		await mark(db, me, 'unread', targets);
		expect(await count('unread')).toBe(all.length);
		await mark(db, me, 'read', targets);
		expect(await count('unread')).toBe(0);
		await mark(db, 'someone-else', 'unread', targets);
		expect(await count('unread')).toBe(0);

		await setNoReplies(db, me, all[0].id, false);
		await restoreMarks(db, me, before);
		expect([await count('unread'), await count('unanswered')]).toEqual(was);
	});

	it('tidies every old chat at once, leaving newer ones and your own marks', async () => {
		await run(pretend());
		const total = async (which: 'unread' | 'unanswered') =>
			(await inbox(db, me, { ...query, [which]: true })).total;
		const was = [await total('unread'), await total('unanswered')];
		// Later than every pretend chat, so all are older than a month.
		const later = new Date(NOW.getTime() + 40 * DAY);
		const counts = await tidyCounts(db, me, 30, later);
		expect(counts.noReply).toBeGreaterThan(0);
		expect(await tidyCounts(db, me, 365, NOW)).toEqual({ read: 0, noReply: 0 });
		expect(await tidyCounts(db, 'someone-else', 30, later)).toEqual({ read: 0, noReply: 0 });

		const before = await tidy(db, me, 'noReply', 30, later);
		expect(before).toHaveLength(counts.noReply);
		expect(await total('unanswered')).toBe(0);
		await restoreMarks(db, me, before);
		expect([await total('unread'), await total('unanswered')]).toEqual(was);

		const [first] = (await inbox(db, me, query)).rows.map((r) => r.conversation);
		await mark(db, me, 'unread', [{ id: first.id, at: first.lastAt! }]);
		await tidy(db, me, 'read', 30, later);
		expect(await total('unread')).toBe(1);
	});

	it('does not wait on a chat once you have written to them on another', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['+15555550101', '+15555550102']));
		const second = gvChat('15555550102', 'Alex work');
		const data = pretend();
		data.chats.push(second);
		data.messages[second.id] = history(second, 2, ago(2));
		await run(settle(data));
		await linkHandles(db, me);
		const [first, other] = [alex, second].map((c) => conversationId('gv', c.id));
		const say = async (id: string, fromMe: boolean, hours: number) => {
			const at = new Date(NOW.getTime() + hours * 3_600_000);
			const row = { ownerId: me, conversationId: id, id: `at-${hours}`, fromMe, at, text: 'x' };
			await db.insert(message).values(row);
			await summarise(db, me, id);
		};
		/** In the list's filter, and as the person's screen is told. */
		const waits = async () => {
			const listed = await inbox(db, me, { ...query, unanswered: true });
			const theirs = (await chat(db, me, { person: 'alex' })).conversations;
			const told = theirs.filter((c) => c.unanswered).map((c) => c.id);
			const filtered = listed.rows.map((r) => r.conversation.id);
			expect(told.sort()).toEqual(filtered.filter((id) => id === first || id === other).sort());
			return told;
		};

		await say(first, false, 1);
		await say(other, true, 2);
		expect(await waits()).toEqual([]);
		// Newer than your reply, so it waits.
		await say(first, false, 3);
		expect(await waits()).toEqual([first]);
		// Asking by hand still holds.
		await say(other, true, 4);
		await mark(db, me, 'needsReply', [{ id: first, at: new Date(NOW.getTime() + 3 * 3_600_000) }]);
		expect(await waits()).toEqual([first]);
	});

	it('waits after a missed call, not after one you took', async () => {
		await addContacts(contact('alex', 'Alex Rivera', ['+15555550101', '+15555550102']));
		const second = gvChat('15555550102', 'Alex work');
		const data = pretend();
		data.chats.push(second);
		data.messages[second.id] = history(second, 2, ago(2));
		await run(settle(data));
		await linkHandles(db, me);
		const [first, other] = [alex, second].map((c) => conversationId('gv', c.id));
		const theySaid = async (id: string, text: string, hours: number) => {
			const at = new Date(NOW.getTime() + hours * 3_600_000);
			const row = { ownerId: me, conversationId: id, id: `at-${hours}`, fromMe: false, at, text };
			await db.insert(message).values(row);
			await summarise(db, me, id);
		};
		const waits = async () => {
			const listed = (await inbox(db, me, { ...query, unanswered: true })).rows;
			const theirs = (await chat(db, me, { person: 'alex' })).conversations;
			const told = theirs.filter((c) => c.unanswered).map((c) => c.id);
			expect(listed.map((r) => r.conversation.id).filter((id) => told.includes(id))).toEqual(told);
			return told.sort();
		};

		await theySaid(first, 'Can you talk?', 1);
		await theySaid(other, 'Missed voice call', 2);
		expect(await waits()).toEqual([first, other].sort());
		// Talking on one number covers what came before on the other.
		await theySaid(other, 'Voice call • 54 secs', 3);
		expect(await waits()).toEqual([]);
		await theySaid(other, 'Missed voice call', 4);
		expect(await waits()).toEqual([other]);
	});

	it('keeps plain text where Beeper sends HTML codes', async () => {
		const data = pretend();
		const [first] = data.messages[stranger.id];
		first.text = '&quot;Fish &amp; chips&quot; &lt;3, typed &amp;quot; and <b>';
		await run(settle(data));
		const wanted = '"Fish & chips" <3, typed &quot; and <b>';
		expect((await stored(stranger.id)).map((m) => m.text)).toContain(wanted);
	});

	it('shows an HTML message as plain text, and keeps it as it came', async () => {
		await run(pretend());
		const id = conversationId('gv', stranger.id);
		const at = new Date(NOW.getTime() + 3_600_000);
		const html = '<p>Hello<br>there</p>';
		await db
			.insert(message)
			.values({ ownerId: me, conversationId: id, id: 'html', at, text: html });
		await summarise(db, me, id);
		expect((await chat(db, me, { conversation: id })).messages.at(-1)!.text).toBe('Hello\nthere');
		const listed = (await inbox(db, me, query)).rows.find((r) => r.conversation.id === id)!;
		expect(listed.message.text).toBe('Hello\nthere');
		expect((await stored(stranger.id)).at(-1)!.text).toBe(html);
	});

	it('keeps an archived contact’s chat on your screen, and out of the rest', async () => {
		await addContacts({ ...contact('alex', 'Alex Rivera', ['+15555550101']), archivedAt: NOW });
		await run(pretend());
		await linkHandles(db, me);
		// What agents, automations and notifications are given.
		expect((await inbox(db, me, query)).all).toBe(2);
		const mine = await inbox(db, me, query, { archived: true });
		expect(mine.all).toBe(3);
		expect(mine.rows.some((r) => r.conversation.participantIds.includes('alex'))).toBe(true);
		expect((await chat(db, me, { person: 'alex' })).messages.length).toBeGreaterThan(0);
	});

	it('keeps each owner to their own messages', async () => {
		await run(pretend());
		expect((await inbox(db, 'someone-else', query)).all).toBe(0);
		const id = conversationId('gv', alex.id);
		expect((await chat(db, 'someone-else', { conversation: id })).messages).toEqual([]);
	});
});

describe('reactions written out as text', () => {
	const sam = gvChat('15555550123', 'Sam Pretend');
	const LIKE = 'Liked “See you at six”';

	/** A chat of these lines, an hour apart. `me:` in front makes one yours. */
	function said(lines: string[], unreadCount = 0): Pretend {
		const found = { ...structuredClone(sam), unreadCount };
		const items = history(found, lines.length, ago(1), 3_600_000).map((m, i) => {
			const mine = lines[i].startsWith('me:');
			return {
				...m,
				isSender: mine,
				senderID: mine ? '@me:pretend' : found.participants!.items![1].id,
				text: lines[i].replace(/^me:/, '')
			};
		});
		return settle({ accounts: [gvAccount], chats: [found], messages: { [found.id]: items } });
	}

	const listed = async () => (await inbox(db, me, query)).rows[0];
	const flags = async () => (await stored(sam.id)).map((m) => m.reaction);

	it('does not leave the chat waiting, unread or previewed by one of theirs', async () => {
		const data = said(['me:See you at six', LIKE], 1);
		await run(data);
		await run(data);
		expect(await flags()).toEqual([false, true]);
		expect(await listed()).toMatchObject({
			message: { text: 'See you at six', senderId: 'me' },
			conversation: { unanswered: false, unread: false }
		});
		const page = await chat(db, me, { conversation: conversationId('gv', sam.id) });
		expect(page.messages.map((m) => !!m.reaction)).toEqual([false, true]);
	});

	it('stays unread when something said is unread as well', async () => {
		await run(said(['me:Hi', 'Are you coming?', LIKE], 2));
		expect(await listed()).toMatchObject({
			message: { text: 'Are you coming?' },
			conversation: { unanswered: true, unread: true }
		});
	});

	it('does not count yours as an answer, even with HTML codes', async () => {
		await run(said(['Dinner on Friday?', 'me:Reacted 😊 to &quot;Dinner on Friday?&quot;']));
		expect(await flags()).toEqual([false, true]);
		expect((await listed()).conversation.unanswered).toBe(true);
	});

	it('leaves a question about a message as a message', async () => {
		await run(said(['me:See you at six', 'Questioned “See you at six”']));
		expect(await flags()).toEqual([false, false]);
		expect((await listed()).conversation.unanswered).toBe(true);
	});

	it('is still one after it is deleted', async () => {
		const data = said(['me:See you at six', LIKE]);
		await run(data);
		Object.assign(data.messages[sam.id][1], { isDeleted: true, text: '' });
		await run(data);
		expect(await flags()).toEqual([false, true]);
	});

	it('marks the ones already stored, and puts the list right', async () => {
		await run(said(['me:See you at six', LIKE], 1));
		const id = conversationId('gv', sam.id);
		// As an earlier version left it.
		await db.update(message).set({ reaction: false }).where(eq(message.ownerId, me));
		await summarise(db, me, id);
		await db
			.update(conversation)
			.set({ seenAt: null })
			.where(and(eq(conversation.ownerId, me), eq(conversation.id, id)));
		expect((await listed()).conversation).toMatchObject({ unanswered: true, unread: true });

		await markWrittenReactions(db);
		await markWrittenReactions(db);
		expect(await flags()).toEqual([false, true]);
		expect(await listed()).toMatchObject({
			message: { text: 'See you at six' },
			conversation: { unanswered: false, unread: false }
		});
	});

	it('shows no preview where there is nothing but reactions', async () => {
		await run(said([LIKE]));
		const id = conversationId('gv', sam.id);
		await db.update(message).set({ reaction: false }).where(eq(message.ownerId, me));
		await summarise(db, me, id);
		await markWrittenReactions(db);
		expect(await listed()).toMatchObject({
			message: { text: '' },
			conversation: { unanswered: false }
		});
	});

	it('is told from a message the same way when a send is checked', () => {
		const reactsTo = (m: BeeperMessage) => reacts(messageOf(m));
		const m = { id: '1', timestamp: NOW.toISOString(), type: 'TEXT' };
		expect(reactsTo({ ...m, text: 'Loved &quot;See you&quot;' })).toBe(true);
		expect(reactsTo({ ...m, type: 'REACTION', text: '❤️' })).toBe(true);
		expect(reactsTo({ ...m, text: 'Loved it, thank you' })).toBe(false);
	});
});

describe('messages you send', () => {
	it('never shows a sent message twice once its real id arrives', async () => {
		const data = pretend();
		await run(data);
		const last = data.messages[alex.id].at(-1)!;
		const sentAt = new Date(Date.parse(last.timestamp) + 60_000).toISOString();
		const mine = {
			type: 'TEXT',
			senderID: '@me:pretend',
			isSender: true,
			text: 'On my way',
			timestamp: sentAt
		};
		data.messages[alex.id].push({ ...mine, id: 'local-temp', sortKey: '99999998' });
		await run(data);
		expect((await stored(alex.id)).filter((m) => m.text === 'On my way')).toHaveLength(1);
		const list = data.messages[alex.id];
		list.splice(
			list.findIndex((m) => m.id === 'local-temp'),
			1,
			{ ...mine, id: 'real-1', sortKey: '99999999' }
		);
		await run(data);
		const kept = (await stored(alex.id)).filter((m) => m.text === 'On my way');
		expect(kept.map((m) => m.id)).toEqual(['real-1']);
	});

	it('takes the receipt Beeper reports, and only ever moves it forward', async () => {
		const data = pretend();
		const first = data.messages[alex.id].findLast((m) => m.isSender)!;
		const them = alex.participants!.items![1].id;
		const receipt = async () => (await stored(alex.id)).find((m) => m.id === first.id)!.receipt;
		Object.assign(first, { sendStatus: { status: 'SUCCESS', deliveredToUsers: [] } });
		await run(data);
		expect(await receipt()).toBe('sent');
		Object.assign(first, { sendStatus: { status: 'SUCCESS', deliveredToUsers: [them] } });
		await run(data);
		expect(await receipt()).toBe('delivered');
		Object.assign(first, { seen: { [them]: '2026-12-09T13:00:00Z' } });
		await run(data);
		expect(await receipt()).toBe('read');
		// A thinner answer later does not take it back.
		Object.assign(first, { seen: undefined, sendStatus: { status: 'SUCCESS' } });
		await run(data);
		expect(await receipt()).toBe('read');
	});

	it('shows read where Beeper says so, even if they have not written back since', async () => {
		// WhatsApp has receipts; the Google Voice chats above do not.
		const wa: BeeperChat = {
			...structuredClone(alex),
			id: '!wa:pretend',
			accountID: 'WhatsApp'
		};
		const data = settle({
			accounts: [{ accountID: 'WhatsApp', network: 'WhatsApp' }],
			chats: [wa],
			messages: { [wa.id]: history(wa, 6, ago(1), 3_600_000) }
		});
		const last = data.messages[wa.id].at(-1)!;
		// Make the last message yours, so nothing of theirs follows it.
		Object.assign(last, { isSender: true, senderID: '@me:pretend' });
		await run(data);
		const wanted = async () =>
			(await chat(db, me, { conversation: conversationId('WhatsApp', wa.id) })).messages.find(
				(m) => m.id === last.id
			)!;
		expect((await wanted()).receipt).toBe('sent');
		// A bare "seen" can come on nearly every sent message.
		Object.assign(last, { seen: true });
		await run(data);
		expect((await wanted()).receipt).toBe('sent');
		Object.assign(last, { seen: { [wa.participants!.items![1].id]: true } });
		await run(data);
		expect((await wanted()).receipt).toBe('read');
	});
});

describe('replies and reactions', () => {
	it('keeps which message a message answers, and shows a piece of it', async () => {
		const data = pretend();
		const list = data.messages[alex.id];
		const theirs = list.findLast((m) => !m.isSender)!;
		const mine = list.findLast((m) => m.isSender)!;
		Object.assign(theirs, { text: 'Are you free on Saturday?' });
		Object.assign(mine, { linkedMessageID: theirs.id });
		await run(data);
		const page = await chat(db, me, { conversation: conversationId('gv', alex.id) });
		const reply = page.messages.find((m) => m.id === mine.id)!;
		expect(reply.replyTo).toMatchObject({
			id: theirs.id,
			mine: false,
			text: 'Are you free on Saturday?'
		});
		// A message that answers nothing has no quote.
		expect(page.messages.find((m) => m.id === theirs.id)!.replyTo).toBeUndefined();
	});

	it('still points at an answered message that is not stored', async () => {
		const data = pretend();
		const mine = data.messages[alex.id].findLast((m) => m.isSender)!;
		Object.assign(mine, { linkedMessageID: 'long-gone' });
		await run(data);
		const page = await chat(db, me, { conversation: conversationId('gv', alex.id) });
		expect(page.messages.find((m) => m.id === mine.id)!.replyTo).toEqual({
			id: 'long-gone',
			mine: false,
			text: ''
		});
	});

	it('tells your reactions from other people’s', async () => {
		const data = pretend();
		const target = data.messages[alex.id].findLast((m) => !m.isSender)!;
		Object.assign(target, {
			reactions: [
				{ reactionKey: '❤️', participantID: '@me:pretend' },
				{ reactionKey: '👍', participantID: alex.participants!.items![1].id }
			]
		});
		await run(data);
		const page = await chat(db, me, { conversation: conversationId('gv', alex.id) });
		const found = page.messages.find((m) => m.id === target.id)!;
		expect(found.reactions).toEqual(['❤️', '👍']);
		expect(found.myReactions).toEqual(['❤️']);
	});
});

describe('the same words sent twice', () => {
	const twice = (chatId: string, data: Pretend) => {
		const at = NOW.getTime() + 60_000;
		for (const n of [1, 2]) {
			data.messages[chatId].push({
				id: `again-${n}`,
				sortKey: `9000000${n}`,
				senderID: '@me:pretend',
				isSender: true,
				timestamp: new Date(at + n * 1000).toISOString(),
				type: 'TEXT',
				text: 'On my way'
			});
		}
		return settle(data);
	};

	it('stays two messages when they arrive on different pages', async () => {
		const data = pretend();
		await run(data);
		const fake = standin(twice(alex.id, data), 1);
		await ingest(db, me, beeperReader(fake.api), { now: () => NOW, pause: 0, backfillPages: 0 });
		const ids = (await stored(alex.id)).map((m) => m.id);
		expect(ids).toEqual(expect.arrayContaining(['again-1', 'again-2']));
	});
});

it('keeps what a chat says about voice messages, and notices when it changes', async () => {
	const data = pretend();
	await run(data);
	expect((await row(alex.id)).voiceSeconds).toBeNull();
	const chat = data.chats.find((c) => c.id === alex.id)!;
	chat.capabilities = {
		attachments: {
			'org.matrix.msc3245.voice': { mimeTypes: { 'audio/ogg': 2 }, maxDuration: 60 }
		}
	};
	await run(data);
	expect((await row(alex.id)).voiceSeconds).toBe(60);
	delete chat.capabilities;
	await run(data);
	expect((await row(alex.id)).voiceSeconds).toBeNull();
});

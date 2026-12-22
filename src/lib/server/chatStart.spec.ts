import { eq } from 'drizzle-orm';
import { emptyContact } from '../contact.ts';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { beeperReader } from './backend/beeper.ts';
import type { MessageReader, MessageSender } from './backend/index.ts';
import { beeperApi } from './beeper/api.ts';
import { beeperSender } from './beeper/send.ts';
import { standin, type Pretend, type Sending } from './beeper/standin.ts';
import { setChannel } from './channels.ts';
import { openDb, type Db } from './db/index.ts';
import { chatStart, person } from './db/schema.ts';
import { matrixReader } from './matrix/reader.ts';
import { matrixSender } from './matrix/send.ts';
import { matrixStandin } from './matrix/standin.ts';
import { bringIn } from './newChat.ts';
import { findPeople } from './findPeople.ts';
import { PER_MINUTE, Refused, startChat } from './outbox.ts';
import { ensureUser, personSchema } from './records.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const later = (ms: number) => new Date(NOW.getTime() + ms);

const pretend: Pretend = {
	accounts: [
		{ accountID: 'wa', network: 'WhatsApp' },
		{ accountID: 'ig', network: 'Instagram' }
	],
	chats: [],
	messages: {},
	contacts: {
		wa: [
			{ id: '@alex:pretend', fullName: 'Alex', phoneNumber: '+15555550101' },
			{ id: '@sam:pretend', fullName: 'Sam', phoneNumber: '+15555550102' },
			{ id: '@lee:pretend', fullName: 'Lee Made-up', phoneNumber: '+15555550177' }
		]
	}
};
const sending: Sending = { token: 'made-up-send-token', sent: [] };
const server = standin(pretend).serve(0, 'read', sending);

let db: Db;
let port = 0;
let owner = 0;
let me = '';

beforeAll(async () => {
	db = await openDb({});
	if (!server.listening) await once(server, 'listening');
	port = (server.address() as AddressInfo).port;
});
afterAll(() => void server.close());

beforeEach(async () => {
	pretend.chats = [];
	pretend.messages = {};
	Object.assign(sending, { sent: [], started: [], answer: undefined, startAnswer: undefined });
	me = `starter-${++owner}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
	await contact('alex', 'Alex', '+15555550101');
	await contact('sam', 'Sam', '+15555550102');
});

async function contact(id: string, name: string, phone: string, extra: object = {}) {
	const data = personSchema.parse({
		...emptyContact(),
		id,
		name: { given: name },
		phones: [{ value: phone }],
		tier: 'Friend',
		about: '',
		identities: [],
		notes: [],
		...extra
	});
	await db
		.insert(person)
		.values({ ownerId: me, id, data })
		.onConflictDoUpdate({ target: [person.ownerId, person.id], set: { data } });
}

const beeper = () => ({
	reader: beeperReader(beeperApi('read', port)),
	sender: { ...beeperSender(sending.token, port), starts: () => true } as MessageSender
});

let tap = 0;
const asked = (extra: object = {}) => ({
	id: `00000000-0000-4000-8000-${String(++tap).padStart(12, '0')}`,
	accountId: 'wa',
	personIds: ['alex'],
	title: '',
	text: 'Made-up hello',
	...extra
});

function start(
	request = asked(),
	{ reader, sender }: { reader: MessageReader; sender: MessageSender } = beeper(),
	now = NOW
) {
	const into = (chatId: string, accountId: string, personId?: string) =>
		bringIn(db, me, reader, chatId, accountId, personId, 0);
	return startChat(db, me, request, sender, reader, into, now);
}

it('makes a one-to-one chat and sends the first message once', async () => {
	const request = asked();
	const made = await start(request);
	expect(made.sent).toMatchObject({ state: 'sending', text: 'Made-up hello' });
	await start(request);
	expect(sending.started).toEqual([
		{
			path: '/v1/chats/start',
			body: { accountID: 'wa', user: { phoneNumber: '+15555550101' }, allowInvite: false }
		}
	]);
	expect(sending.sent).toEqual([{ chatId: '!new-1:pretend', text: 'Made-up hello' }]);
});

it('opens a one-to-one chat that is already there, sending nothing', async () => {
	const made = await start();
	const again = await start();
	expect(again).toEqual({ conversationId: made.conversationId, existing: true });
	expect(sending.started).toHaveLength(1);
	expect(sending.sent).toHaveLength(1);
});

it('makes a new group each time you ask, with its name', async () => {
	const group = { personIds: ['alex', 'sam'], title: 'Made-up crew' };
	const one = await start(asked(group));
	const two = await start(asked(group));
	expect(one.conversationId).not.toBe(two.conversationId);
	expect(sending.started![0]).toEqual({
		path: '/v1/chats',
		body: {
			accountID: 'wa',
			type: 'group',
			participantIDs: ['@alex:pretend', '@sam:pretend'],
			title: 'Made-up crew'
		}
	});
});

it('makes nothing when someone is not found', async () => {
	await contact('kim', 'Kim', '+15555550199');
	const request = asked({ personIds: ['alex', 'kim'], title: 'Made-up crew' });
	const answer = await start(request);
	expect(answer).toEqual({
		none: true,
		refused: 'Beeper did not find Kim there. No chat was made.'
	});
	expect(sending.started).toEqual([]);
	// The same tap again says so too.
	expect(await start(request)).toEqual(answer);
});

it('never asks again once a chat may have been made', async () => {
	sending.startAnswer = 500;
	const request = asked();
	expect(await start(request)).toMatchObject({ unsure: true });
	sending.startAnswer = undefined;
	expect(await start(request)).toMatchObject({ unsure: true });
	expect(sending.started).toHaveLength(1);
	expect(sending.sent).toEqual([]);
});

it('sends the message on a second tap when the chat could not be read at first', async () => {
	const { reader, sender } = beeper();
	const request = asked();
	const away = {
		...reader,
		chat: () => Promise.reject(new Error('not yet'))
	};
	expect(await start(request, { reader: away, sender })).toMatchObject({ made: true });
	expect((await start(request, { reader, sender })).sent).toBeDefined();
	expect(sending.started).toHaveLength(1);
	expect(sending.sent).toHaveLength(1);
});

it.each([
	['do not contact', { doNotContact: true }],
	['archived', { archivedAt: NOW }]
])('refuses a group with anyone %s', async (_, mark) => {
	await contact('sam', 'Sam', '+15555550102', mark);
	const group = asked({ personIds: ['alex', 'sam'], title: 'Made-up crew' });
	await expect(start(group)).rejects.toThrow(Refused);
	expect(sending.started).toEqual([]);
});

it('keeps to the channel switch, the networks it knows and saved contacts', async () => {
	await setChannel(db, me, 'WhatsApp', false);
	await expect(start()).rejects.toThrow('paused');
	await expect(start(asked({ accountId: 'ig' }))).rejects.toThrow('Start it in Instagram');
	await expect(start(asked({ personIds: ['nobody'] }))).rejects.toThrow('saved contacts');
	expect(sending.started).toEqual([]);
});

it('counts chats that were not made towards the limit', async () => {
	await db.insert(chatStart).values(
		Array.from({ length: PER_MINUTE }, (_, i) => ({
			ownerId: me,
			id: `failed-${i}`,
			accountId: 'wa',
			state: 'failed' as const,
			createdAt: NOW
		}))
	);
	await expect(start(asked(), beeper(), later(1000))).rejects.toThrow('a lot at once');
	await start(asked(), beeper(), later(61_000));
	expect(await db.select().from(chatStart).where(eq(chatStart.ownerId, me))).toHaveLength(
		PER_MINUTE + 1
	);
});

it('does both over Matrix', async () => {
	const matrix = await matrixStandin();
	const config = {
		url: matrix.url,
		token: matrix.token,
		secret: matrix.provisioningSecret,
		bridges: [{ network: 'whatsapp', url: matrix.url }]
	};
	const over = { reader: matrixReader(config), sender: matrixSender(config) };
	const on = { accountId: 'matrix:whatsapp' };
	const direct = await start(asked(on), over);
	expect(direct.sent).toBeDefined();
	const group = await start(
		asked({ ...on, personIds: ['alex', 'sam'], title: 'Made-up crew' }),
		over
	);
	expect(group.sent).toBeDefined();
	expect(matrix.started).toMatchObject([
		{ path: '/_matrix/provision/v3/create_dm/%2B15555550101', body: {} },
		{
			path: '/_matrix/provision/v3/create_group/group',
			body: { participants: ['15555550101', '15555550102'], name: { name: 'Made-up crew' } }
		}
	]);

	matrix.behaviour.startAnswer = 500;
	const unsure = asked({ ...on, personIds: ['alex', 'sam'], title: 'Again' });
	expect(await start(unsure, over)).toMatchObject({ unsure: true });
	await start(unsure, over);
	expect(matrix.started).toHaveLength(3);
	await matrix.close();
});

const lee = { name: 'Lee', phone: '+1 (555) 555-0177' };

it('starts a chat with someone found on the network who is not a contact', async () => {
	const request = asked({ personIds: [], others: [lee] });
	const made = await start(request);
	expect(made.sent).toMatchObject({ state: 'sending', text: 'Made-up hello' });
	expect(sending.started).toEqual([
		{
			path: '/v1/chats/start',
			body: { accountID: 'wa', user: { phoneNumber: '+15555550177' }, allowInvite: false }
		}
	]);
	// The same tap again changes nothing.
	await start(request);
	expect(sending.started).toHaveLength(1);
	expect(sending.sent).toHaveLength(1);
	// Another tap finds the chat that is there.
	expect(await start(asked({ personIds: [], others: [lee] }))).toEqual({
		conversationId: made.conversationId,
		existing: true
	});
	expect(sending.started).toHaveLength(1);
});

it('puts found people in a group with saved contacts', async () => {
	await start(asked({ personIds: ['alex'], others: [lee], title: 'Made-up crew' }));
	expect(sending.started![0].body).toMatchObject({
		type: 'group',
		participantIDs: ['@alex:pretend', '@lee:pretend']
	});
});

it('treats a found person who is a saved contact as that contact', async () => {
	// Sam's number, found rather than picked, is still Sam.
	await contact('sam', 'Sam', '+15555550102', { doNotContact: true });
	const other = [{ name: 'Someone', phone: '+15555550102' }];
	await expect(start(asked({ personIds: [], others: other }))).rejects.toThrow('do not contact');
	await contact('sam', 'Sam', '+15555550102', { archivedAt: NOW });
	await expect(start(asked({ personIds: ['alex'], others: other }))).rejects.toThrow('archived');
	expect(sending.started).toEqual([]);

	await contact('sam', 'Sam', '+15555550102');
	await start(asked({ personIds: [], others: other }));
	expect(sending.started).toHaveLength(1);
});

it('makes nothing for a number that cannot be used or a person not found', async () => {
	await expect(
		start(asked({ personIds: [], others: [{ name: 'Kim', phone: '123' }] }))
	).rejects.toThrow('No phone number for Kim.');
	await expect(start(asked({ personIds: [], others: [] }))).rejects.toThrow('Pick someone');
	const unknown = { name: 'Kim', phone: '+15555550166' };
	const answer = await start(asked({ others: [unknown], title: 'Made-up crew' }));
	expect(answer).toMatchObject({ none: true });
	expect(sending.started).toEqual([]);
});

it('searches the network the owner picked, and says who is a contact', async () => {
	const { reader } = beeper();
	const on = (query: string, account = 'wa') => findPeople(db, me, reader, account, query);

	const lees = await on('lee');
	expect(lees).toEqual({
		people: [{ name: 'Lee Made-up', phone: '+15555550177' }],
		searched: true
	});
	// A number typed in: the network knows it, so it is shown once.
	expect((await on('+15555550177')).typed).toBeUndefined();
	expect((await on('+15555550133')).typed).toEqual({ name: '+15555550133', phone: '+15555550133' });

	// Contacts are named, and those who must not be written to say so.
	await contact('sam', 'Sam', '+15555550102', { doNotContact: true });
	expect((await on('sam')).people).toEqual([
		{
			name: 'Sam',
			phone: '+15555550102',
			personId: 'sam',
			refused: 'Sam is marked do not contact.'
		}
	]);

	// Too short, or a network that cannot start chats, is not asked.
	expect(await on('l')).toEqual({ people: [], searched: true });
	expect(await on('lee', 'ig')).toEqual({ people: [], searched: false });
});

it('does not search where the source cannot', async () => {
	const { reader } = beeper();
	const answer = await findPeople(db, me, { accounts: reader.accounts }, 'wa', '+15555550133');
	expect(answer.searched).toBe(false);
	expect(answer.people).toEqual([]);
	expect(answer.typed?.phone).toBe('+15555550133');
});

it('is reached only from your own tap', () => {
	const files = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((f) =>
			f.isDirectory() ? files(`${dir}/${f.name}`) : [`${dir}/${f.name}`]
		);
	const callers = files('src').filter(
		(f) => !f.includes('.spec.') && /\bstartChat\(\s*db\b/.test(readFileSync(f, 'utf8'))
	);
	expect(callers).toEqual(['src/lib/server/outbox.ts', 'src/routes/api/messages/+server.ts']);
});

import { beforeAll, expect, it } from 'vitest';
import type { Task } from '../types.ts';
import { openDb, type Db } from './db/index.ts';
import { channelIdentity, conversation, participant } from './db/schema.ts';
import { ensureUser, load, save } from './records.ts';
import { wakeForReply } from './wake.ts';

const NOW = new Date('2026-12-08T18:00:00Z');
const hours = (n: number) => new Date(NOW.getTime() + n * 3_600_000);
const me = 'waker';
let db: Db;

const task = (id: string, extra: Partial<Task>): Task => ({
	id,
	type: 'own',
	title: id,
	reason: '',
	assignee: 'me',
	priority: 'Medium',
	since: hours(-48),
	status: 'todo',
	statusChangedAt: hours(-24),
	snoozedUntil: hours(72),
	wakeOnReply: true,
	...extra
});

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: me, name: me, email: 'waker@example.com' });
	await db.insert(channelIdentity).values({
		ownerId: me,
		id: 'ci',
		channel: 'WhatsApp',
		handle: '+15550001',
		normalised: '+15550001',
		name: 'Ann',
		contactId: 'ann',
		confirmed: true
	});
	for (const [id, kind] of [
		['chat', 'direct'],
		['group', 'group']
	] as const) {
		await db.insert(conversation).values({
			ownerId: me,
			id,
			accountId: 'wa',
			chatId: `!${id}:pretend`,
			channel: 'WhatsApp',
			kind
		});
		await db.insert(participant).values({ ownerId: me, conversationId: id, identityId: 'ci' });
	}
	const person = {
		id: 'ann',
		name: { given: 'Ann' },
		phones: [],
		emails: [],
		addresses: [],
		organizations: [],
		urls: [],
		labels: [],
		tier: 'Friend',
		about: '',
		identities: [],
		notes: []
	};
	const tasks = [
		task('by-chat', { conversationId: 'chat', personId: 'ann' }),
		task('by-person', { personId: 'ann' }),
		task('other-chat', { conversationId: 'group', personId: 'ann' }),
		task('about-her', {
			conversationId: 'elsewhere',
			personId: 'ann',
			origin: { ruleName: 'Reconnect', runId: 'r', at: hours(-48), aboutPerson: true }
		}),
		task('plain-snooze', { personId: 'ann', wakeOnReply: undefined }),
		task('snoozed-since', { personId: 'ann', statusChangedAt: hours(1) })
	];
	await save(db, me, [
		{ kind: 'person', version: 0, record: person },
		...tasks.map((record) => ({ kind: 'task' as const, version: 0, record }))
	]);
});

const awake = async () =>
	(await load(db, me)).tasks.filter((t) => t.snoozedUntil! <= NOW).map((t) => t.id);

it('leaves a person’s task asleep when a group they are in speaks', async () => {
	await wakeForReply(db, me, 'group', NOW, NOW);
	expect(await awake()).toEqual(['other-chat']);
});

it('wakes what waits on this chat or this person, and nothing else', async () => {
	await wakeForReply(db, me, 'chat', NOW, NOW);
	expect((await awake()).sort()).toEqual(['about-her', 'by-chat', 'by-person', 'other-chat']);
});

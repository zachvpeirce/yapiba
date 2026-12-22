import { randomBytes } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ALERT_PREFS, devicePrefs, type DevicePrefs } from '../alerts.ts';
import { defaultGeneral, setGeneral } from '../general.ts';
import { openDb, type Db } from './db/index.ts';
import { conversation, outbox, person, session, task } from './db/schema.ts';
import { PASSED } from './outbox.ts';
import { device } from './push.standin.ts';
import { deviceId, subscribe, unsubscribe } from './push.ts';
import { ensureUser } from './records.ts';
import { tickReminders } from './reminders.ts';

// Los Angeles is UTC-8 in December: quiet hours are 22:00 to 08:00 there.
const at = (day: number, hour: number, minute = 0) =>
	new Date(Date.UTC(2026, 11, day, hour + 8, minute));
const NOON = at(15, 12);
const LONG_AGO = at(1, 12);

let db: Db;
let n = 0;
let me = '';
let status = 201;
let sent: { url: string; headers: Record<string, string>; body: Uint8Array }[] = [];
const pretend = (async (url: string, init: RequestInit) => {
	sent.push({
		url,
		headers: init.headers as Record<string, string>,
		body: init.body as Uint8Array
	});
	return new Response(null, { status });
}) as typeof fetch;

beforeAll(async () => {
	db = await openDb({});
	setGeneral({ ...defaultGeneral(), timeZone: 'America/Los_Angeles' });
});
afterAll(() => setGeneral(defaultGeneral()));
beforeEach(async () => {
	sent = [];
	status = 201;
	// Each test has an owner of its own, and the sweep visits every owner: clear the others.
	if (me) for (const d of devicesMade) await unsubscribe(db, me, d);
	devicesMade = [];
	me = `remind-${++n}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});

let devicesMade: string[] = [];
async function add(prefs: Partial<DevicePrefs> = {}, createdAt = LONG_AGO) {
	const d = device(randomBytes(4).toString('hex'));
	const id = randomBytes(8).toString('hex');
	await db.insert(session).values({ id, userId: me, token: id, expiresAt: new Date('2999-01-01') });
	const chosen = { ...devicePrefs(DEFAULT_ALERT_PREFS), showPreview: true, ...prefs };
	await subscribe(db, me, { endpoint: d.endpoint, keys: d.keys, prefs: chosen }, id, createdAt);
	devicesMade.push(deviceId(d.endpoint));
	return d;
}

const tick = (now = NOON) => tickReminders(db, { now, leader: () => true, fetch: pretend });
const read = (d: ReturnType<typeof device>) =>
	sent.filter((s) => s.url === d.endpoint).map((s) => d.read(s.body));

async function addTask(id: string, extra: object = {}, createdAt = LONG_AGO) {
	const data = {
		id,
		type: 'own',
		title: `Task ${id}`,
		reason: '',
		assignee: 'me',
		priority: 'Medium',
		since: LONG_AGO,
		status: 'todo',
		...extra
	};
	await db.insert(task).values({ ownerId: me, id, data, createdAt });
}

async function addPerson(id: string, extra: object = {}) {
	const data = {
		id,
		name: { given: id },
		phones: [],
		emails: [],
		birthday: { month: 12, day: 15, year: 1990 },
		...extra
	};
	await db.insert(person).values({ ownerId: me, id, data });
}

async function addHeld(
	id: string,
	when = at(15, 11),
	problem = 'They wrote after you scheduled it.'
) {
	await db
		.insert(conversation)
		.values({
			ownerId: me,
			id: 'chat',
			accountId: 'wa',
			chatId: 'chat',
			channel: 'WhatsApp',
			kind: 'direct',
			title: 'Sam Example'
		})
		.onConflictDoNothing();
	await db.insert(outbox).values({
		ownerId: me,
		id,
		conversationId: 'chat',
		text: 'Private words',
		state: 'held',
		problem,
		createdAt: LONG_AGO,
		updatedAt: when
	});
}

describe('a held message', () => {
	it('is told once, stays on screen, and waits days for a device that is off', async () => {
		const d = await add();
		await addHeld('o1');
		await tick();
		await tick(at(15, 12, 1));
		expect(read(d)).toEqual([
			{
				title: 'Message to Sam Example is waiting',
				body: 'Not sent. They wrote after you scheduled it.',
				url: '/thread/chat',
				tag: 'yap-unsent:o1',
				at: at(15, 11).getTime(),
				keep: true
			}
		]);
		expect(sent[0].headers.TTL).toBe(3 * 24 * 3600);
	});

	it('is told again when held again', async () => {
		const d = await add();
		await addHeld('o1');
		await tick();
		await db
			.update(outbox)
			.set({ updatedAt: at(15, 13) })
			.where(and(eq(outbox.ownerId, me), eq(outbox.id, 'o1')));
		await tick(at(15, 14));
		expect(read(d)).toHaveLength(2);
	});

	it('names nobody with previews off, and never carries the message', async () => {
		const d = await add({ showPreview: false });
		await addHeld('o1');
		await tick();
		expect(read(d)[0]).toMatchObject({
			title: 'Yapiba',
			body: 'A scheduled message was not sent. It waits for you.'
		});
		expect(JSON.stringify(read(d))).not.toMatch(/Sam|Private/);
	});

	it('waits for quiet hours to end, and reaches a device set up afterwards', async () => {
		await addHeld('o1', at(15, 3));
		const d = await add({}, at(15, 7));
		await tick(at(15, 7, 59));
		expect(sent).toEqual([]);
		await tick(at(15, 8));
		expect(read(d)).toHaveLength(1);
	});

	it('is not told for one put back by Undo', async () => {
		await add();
		await addHeld('o1', at(15, 11), PASSED);
		await tick();
		expect(sent).toEqual([]);
	});

	it('is tried again when the push service did not take it', async () => {
		const d = await add();
		await addHeld('o1');
		status = 500;
		await tick();
		status = 201;
		await tick(at(15, 12, 1));
		await tick(at(15, 12, 2));
		expect(read(d)).toHaveLength(2);
	});
});

describe('a scheduled message that failed or was never confirmed', () => {
	async function end(id: string, state: 'failed' | 'unknown', extra: object = {}) {
		await addHeld(id, at(15, 11), 'The network did not accept it.');
		await db
			.update(outbox)
			.set({ state, wantedAt: at(15, 11), ...extra })
			.where(and(eq(outbox.ownerId, me), eq(outbox.id, id)));
	}

	it('is told, saying to check the chat where it may have gone', async () => {
		const d = await add();
		await end('f', 'failed');
		await end('u', 'unknown');
		await tick();
		await tick(at(15, 13));
		const told = read(d).sort((a, b) => a.tag.localeCompare(b.tag));
		expect(told).toMatchObject([
			{ title: 'Message to Sam Example did not go', keep: true },
			{
				title: 'Message to Sam Example may not have gone',
				body: 'Check the chat before sending it again. The network did not accept it.'
			}
		]);
	});

	it('says to check the chat with previews off too', async () => {
		const d = await add({ showPreview: false });
		await end('u', 'unknown');
		await tick();
		expect(read(d)[0].body).toContain('Check the chat before sending it again.');
	});

	it('leaves out one you sent by tapping Send, a cleared one and an old one', async () => {
		await add();
		await end('tapped', 'failed', { wantedAt: null });
		await end('cleared', 'failed', { cleared: true });
		await end('old', 'unknown', { updatedAt: at(10, 11) });
		await tick();
		expect(sent).toEqual([]);
	});

	it('is told after it was told as held, if it then fails', async () => {
		const d = await add();
		await addHeld('o1');
		await tick();
		await db
			.update(outbox)
			.set({ state: 'failed', wantedAt: at(15, 11), updatedAt: at(15, 13) })
			.where(and(eq(outbox.ownerId, me), eq(outbox.id, 'o1')));
		await tick(at(15, 14));
		expect(read(d).map((m) => m.title)).toEqual([
			'Message to Sam Example is waiting',
			'Message to Sam Example did not go'
		]);
	});
});

describe('tasks', () => {
	it('tells of one due today from the morning, with a link to it', async () => {
		const d = await add({ quietHours: false });
		await addTask('a', { dueOn: '2026-12-15' });
		await addTask('tomorrow', { dueOn: '2026-12-16' });
		await addTask('yesterday', { dueOn: '2026-12-14' });
		await tick(at(15, 7, 59));
		expect(sent).toEqual([]);
		await tick(at(15, 8));
		await tick(at(15, 9));
		expect(read(d)).toMatchObject([{ title: 'Due today', body: 'Task a', url: '/tasks?task=a' }]);
	});

	it('leaves out closed, archived, assigned-away, later and just-typed ones', async () => {
		await add();
		const due = { dueOn: '2026-12-15' };
		await addTask('done', { ...due, status: 'done' });
		await addTask('gone', { ...due, archivedAt: LONG_AGO });
		await addTask('agent', { ...due, assignee: 'research' });
		await addTask('later', { ...due, snoozedUntil: at(16, 8) });
		await addTask('typed', due, at(15, 11));
		await addPerson('old', { archivedAt: LONG_AGO, birthday: undefined });
		await addTask('theirs', { ...due, personId: 'old' });
		await tick();
		expect(sent).toEqual([]);
	});

	it('tells of one a rule made today, and several as one notification', async () => {
		const d = await add();
		await addTask('a', { dueOn: '2026-12-15' });
		await addTask('b', { dueOn: '2026-12-15', source: 'rule' }, at(15, 11));
		await tick();
		await tick(at(15, 13));
		expect(read(d)).toMatchObject([{ title: 'Due today', url: '/tasks' }]);
		expect(read(d)[0].body.split(', ').sort()).toEqual(['Task a', 'Task b']);
	});

	it('tells when a snooze ends, once, and not as due too', async () => {
		const d = await add();
		await addTask('a', { dueOn: '2026-12-15', snoozedUntil: at(15, 14) });
		await tick();
		expect(sent).toEqual([]);
		await tick(at(15, 14));
		await tick(at(15, 15));
		expect(read(d)).toMatchObject([{ title: 'Back on your list', body: 'Task a' }]);
	});

	it('holds a snooze ending at night until morning, and drops a days-old one', async () => {
		const d = await add();
		await addTask('night', { snoozedUntil: at(15, 23) });
		await addTask('stale', { snoozedUntil: at(10, 12) });
		await tick(at(15, 23));
		expect(sent).toEqual([]);
		await tick(at(16, 8));
		expect(read(d)).toMatchObject([{ body: 'Task night' }]);
	});
});

describe('birthdays', () => {
	it('tells on the day, and again next year', async () => {
		const d = await add();
		await addPerson('Sam');
		await addPerson('Quiet', { doNotContact: true });
		await addPerson('Other', { birthday: { month: 12, day: 16 } });
		await tick();
		await tick(at(15, 18));
		expect(read(d)).toMatchObject([
			{ title: 'Sam’s birthday', body: 'Turning 36 today. Say happy birthday?', url: '/people/Sam' }
		]);
		await tick(new Date('2027-12-15T20:00:00Z'));
		expect(read(d)).toHaveLength(2);
	});
});

describe('choices and safety', () => {
	it('follows what each device asked for', async () => {
		const none = await add({
			unsentMessages: false,
			dueTasks: false,
			snoozes: false,
			birthdays: false
		});
		const all = await add();
		await addHeld('o1');
		await addPerson('Sam');
		await addTask('a', { dueOn: '2026-12-15' });
		await tick();
		expect(read(none)).toEqual([]);
		expect(read(all)).toHaveLength(3);
	});

	it('does not tell a device set up after the morning about that morning', async () => {
		await addPerson('Sam');
		await add({}, at(15, 11));
		await tick();
		expect(sent).toEqual([]);
	});

	it('sends nothing for practice data or from a copy without the timers', async () => {
		await add();
		await addHeld('o1');
		await tickReminders(db, { now: NOON, leader: () => false, fetch: pretend });
		vi.stubEnv('YAP_SAMPLE', '1');
		await tick();
		vi.unstubAllEnvs();
		expect(sent).toEqual([]);
	});
});

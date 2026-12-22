import { beforeAll, describe, expect, it } from 'vitest';
import { sample } from '../sample.ts';
import { can, loginMode } from './access.ts';
import { openDb, type Db } from './db/index.ts';
import { ensureUser, load, save } from './records.ts';

let db: Db;
const { people, tasks } = sample(new Date('2026-12-07T18:00:00Z'));
const alex = people[0];

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: 'a', name: 'A', email: 'a@example.com' });
	await ensureUser(db, { id: 'b', name: 'B', email: 'b@example.com' });
});

describe('saving', () => {
	it('gives back exactly what was saved, dates included', async () => {
		const results = await save(db, 'a', [
			{ kind: 'person', version: 0, record: alex },
			{ kind: 'task', version: 0, record: tasks[0] }
		]);
		expect(results.every((r) => r.ok)).toBe(true);
		const got = await load(db, 'a');
		expect(got.people).toEqual([alex]);
		expect(got.tasks).toEqual([tasks[0]]);
		expect(got.versions).toEqual({ 'person:alex': 1, 'task:t-alex': 1 });
	});

	it('keeps the archived date and statusChangedAt through saving and loading', async () => {
		await ensureUser(db, { id: 'c', name: 'C', email: 'c@example.com' });
		const archivedAt = new Date('2026-12-07T18:00:00Z');
		const statusChangedAt = new Date('2026-12-07T19:30:00Z');
		await save(db, 'c', [
			{ kind: 'person', version: 0, record: { ...alex, archivedAt } },
			{ kind: 'task', version: 0, record: { ...tasks[0], archivedAt, statusChangedAt } }
		]);
		const got = await load(db, 'c');
		expect(got.people[0].archivedAt).toEqual(archivedAt);
		expect(got.tasks[0].archivedAt).toEqual(archivedAt);
		expect(got.tasks[0].statusChangedAt).toEqual(statusChangedAt);
	});

	it('refuses a stale screen instead of overwriting', async () => {
		const change = (about: string, version: number) =>
			save(db, 'a', [{ kind: 'person', version, record: { ...alex, about } }]);
		expect((await change('from the phone', 1))[0]).toMatchObject({ ok: true, version: 2 });
		expect((await change('from an old tab', 1))[0]).toMatchObject({ ok: false, why: 'conflict' });
		expect((await load(db, 'a')).people[0].about).toBe('from the phone');
	});

	it('keeps each owner to their own rows', async () => {
		expect((await load(db, 'b')).people).toEqual([]);
		const [update] = await save(db, 'b', [{ kind: 'person', version: 2, record: alex }]);
		expect(update.ok).toBe(false);
		await save(db, 'b', [{ kind: 'person', version: 0, record: { ...alex, about: 'b copy' } }]);
		expect((await load(db, 'a')).people[0].about).toBe('from the phone');
	});

	it('rejects a badly shaped record without blocking the others', async () => {
		const results = await save(db, 'a', [
			{ kind: 'task', version: 0, record: { ...tasks[1], priority: 'Urgent' } },
			{ kind: 'task', version: 0, record: tasks[2] }
		]);
		expect(results.map((r) => r.ok)).toEqual([false, true]);
	});
});

describe('access', () => {
	it('grants nothing unless a role says so', () => {
		expect(can({ role: 'owner' }, 'messaging')).toBe(true);
		expect(can(null, 'tasks')).toBe(false);
	});

	it('allows the local login only on a dev server, from this computer, with nothing set', () => {
		expect(loginMode({}, true, '127.0.0.1')).toBe('local');
		expect(loginMode({}, false, '127.0.0.1')).toBe('closed');
		expect(loginMode({ NODE_ENV: 'production' }, true, '127.0.0.1')).toBe('closed');
		expect(loginMode({}, true, '10.0.0.5')).toBe('closed');
		expect(loginMode({ OIDC_ISSUER: 'x' }, true, '127.0.0.1')).toBe('closed');
		const full = {
			OIDC_ISSUER: 'https://sso.example',
			OIDC_CLIENT_ID: 'c',
			OIDC_CLIENT_SECRET: 's',
			BETTER_AUTH_SECRET: 'example-only-not-a-real-secret-for-tests',
			BETTER_AUTH_URL: 'https://yap.example',
			OWNER_EMAIL: 'me@example.com'
		};
		expect(loginMode(full, false, '10.0.0.1')).toBe('authentik');
		const password = {
			BETTER_AUTH_SECRET: full.BETTER_AUTH_SECRET,
			BETTER_AUTH_URL: full.BETTER_AUTH_URL
		};
		expect(loginMode(password, false, '10.0.0.1')).toBe('password');
		expect(loginMode(password, true, '127.0.0.1')).toBe('password');
		expect(loginMode({ ...password, BETTER_AUTH_SECRET: 'short' }, false, '10.0.0.1')).toBe(
			'closed'
		);
		expect(loginMode({ ...password, OIDC_ISSUER: 'x' }, false, '10.0.0.1')).toBe('closed');
		expect(loginMode({ ...full, OIDC_PROVIDER_ID: '../x' }, false, '10.0.0.1')).toBe('closed');
		// An address that is not https is only for this computer.
		expect(loginMode({ ...full, BETTER_AUTH_URL: 'http://yap.example' }, false, '10.0.0.1')).toBe(
			'closed'
		);
		expect(
			loginMode({ ...full, BETTER_AUTH_URL: 'http://localhost:3000' }, false, '10.0.0.1')
		).toBe('authentik');
		expect(loginMode({}, true, '192.168.1.50')).toBe('closed');
		expect(loginMode({ OIDC_ISSUER: 'x' }, true, '127.0.0.1')).toBe('closed');
	});
});

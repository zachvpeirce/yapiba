import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { ensureUser } from '../records.ts';
import { reloadAutomationSchedule, startAutomations, stopAutomations } from './scheduler.ts';
import { createRule } from './store.ts';

const ME = 'owner-1';
const RULE = `name: Every morning
on:
  kind: schedule.cron
  cron: "0 9 * * *"
steps:
  - action: task.create
    taskType: own
    title: Look
`;

/** The cron jobs now scheduled. */
const jobs = () =>
	(globalThis as { yapAutomationScheduler?: { jobs: unknown[] } }).yapAutomationScheduler?.jobs ??
	[];

let db: Db;

beforeEach(async () => {
	vi.stubEnv('YAP_SAMPLE', '');
	vi.spyOn(console, 'error').mockImplementation(() => {});
	db = await openDb({});
	await ensureUser(db, { id: ME, name: 'Owner', email: 'owner@example.com' });
	await createRule(db, ME, { yaml: RULE, enabled: true });
});

afterEach(async () => {
	await stopAutomations();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

/** A database that is not there for the first `failures` calls. */
function shuttingDown(failures: number) {
	return vi.fn(async () => {
		if (failures-- > 0) throw new Error('the database system is shutting down');
		return db;
	});
}

describe('the cron schedule', () => {
	it('is loaded again after a load that failed at start', async () => {
		startAutomations(shuttingDown(1), { retryFirst: 10 });
		expect(jobs()).toHaveLength(0);
		await vi.waitFor(() => expect(jobs()).toHaveLength(1), { timeout: 3000 });
	});

	it('is not tried again once stopped', async () => {
		const asked = shuttingDown(Infinity);
		startAutomations(asked, { retryFirst: 10 });
		await vi.waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(1));
		await stopAutomations();
		const before = asked.mock.calls.length;
		await new Promise((done) => setTimeout(done, 200));
		expect(asked.mock.calls.length).toBe(before);
	});

	it('has each job once when asked for twice at once', async () => {
		startAutomations(async () => db);
		await Promise.all([reloadAutomationSchedule(), reloadAutomationSchedule()]);
		expect(jobs()).toHaveLength(1);
	});
});

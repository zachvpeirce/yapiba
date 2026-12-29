/**
 * Timezone-aware cron scheduler (`croner`, in the home time zone) for enabled YAML automation rules,
 * plus a lightweight 1-minute watcher for `task.snooze_expired`.
 *
 * Runs strictly inside `runAsLeader()` in `hooks.server.ts`, disabled in `YAP_SAMPLE` mode.
 * Hard invariant: never imports outbox, schedule, or Beeper send code.
 */
import { Cron } from 'croner';
import { eq } from 'drizzle-orm';
import { cronOfTrigger, parseAutomationYaml, triggersOf } from '../../automations/index.ts';
import { timeZone } from '../../general.ts';
import { isClosed } from '../../rules.ts';
import type { Db } from '../db/index.ts';
import { automationRule, task as taskTable } from '../db/schema.ts';
import { load as loadRecords, onRecordSaved } from '../records.ts';
import { drainAutomationEvents, emitAutomationEvent, runPendingSoon } from './events.ts';
import { executeRuleSweep } from './executor.ts';

type SchedulerState = {
	db: () => Promise<Db>;
	jobs: Cron[];
	snoozeTimer?: ReturnType<typeof setInterval>;
	pendingTimer?: ReturnType<typeof setInterval>;
	unsubscribeRecords?: () => void;
	seenSnoozeExpired: Set<string>;
	stopped: boolean;
	/** Counts the loads, so only the latest one builds jobs. */
	loads: number;
	loadAgain?: ReturnType<typeof setTimeout>;
	retryFirst: number;
	retryWait: number;
};

/** How often waiting runs are looked for: what `settle` can be out by. */
const PENDING_EVERY = 10_000;
/** How soon a load that failed is tried again, doubling up to this. */
const LOAD_AGAIN = 2000;
const LOAD_LONGEST = 60_000;

const held = globalThis as { yapAutomationScheduler?: SchedulerState };

async function checkExpiredSnoozes(db: Db, seen: Set<string>): Promise<void> {
	const now = new Date();
	const owners = await db.selectDistinct({ ownerId: taskTable.ownerId }).from(taskTable);
	for (const { ownerId } of owners) {
		const { tasks } = await loadRecords(db, ownerId);
		for (const t of tasks) {
			if (isClosed(t) || t.archivedAt || !t.snoozedUntil) continue;
			const key = `${ownerId}:${t.id}:${t.snoozedUntil.getTime()}`;
			if (t.snoozedUntil <= now && !seen.has(key)) {
				seen.add(key);
				emitAutomationEvent(db, {
					kind: 'task.snooze_expired',
					ownerId,
					taskId: t.id,
					personId: t.personId,
					conversationId: t.conversationId
				});
			}
		}
	}
	// Bound memory for long-running processes.
	if (seen.size > 2000) seen.clear();
}

function stopJobs(state: SchedulerState) {
	for (const job of state.jobs) job.stop();
	state.jobs = [];
}

/**
 * Rebuilds all active `croner` jobs from enabled rules in the database. A load that fails, such as
 * with the database going down, is tried again.
 */
export async function reloadAutomationSchedule(): Promise<void> {
	const state = held.yapAutomationScheduler;
	if (!state || state.stopped || process.env.YAP_SAMPLE) return;

	const load = ++state.loads;
	clearTimeout(state.loadAgain);
	stopJobs(state);
	let rows: (typeof automationRule.$inferSelect)[];
	try {
		const db = await state.db();
		rows = await db.select().from(automationRule).where(eq(automationRule.enabled, true));
	} catch (err) {
		if (state.stopped || load !== state.loads) return;
		console.error(
			'Automation schedule load:',
			err instanceof Error ? err.name : 'error',
			'Trying again.'
		);
		state.loadAgain = setTimeout(reloadAutomationSchedule, state.retryWait).unref();
		state.retryWait = Math.min(state.retryWait * 2, LOAD_LONGEST);
		return;
	}
	// Stopped or asked again while reading: jobs from this read would be stale or doubled.
	if (state.stopped || load !== state.loads) return;
	state.retryWait = state.retryFirst;

	for (const row of rows) {
		try {
			const parsed = parseAutomationYaml(row.yaml);
			if (!parsed.ok) continue;
			const config = parsed.config;
			for (const trigger of triggersOf(config)) {
				const cron = cronOfTrigger(trigger);
				if (!cron) continue;
				const job = new Cron(
					cron,
					{
						timezone: timeZone(),
						protect: true,
						catch: (err) => {
							console.error('Automation cron error:', err instanceof Error ? err.name : 'error');
						}
					},
					async () => {
						if (state.stopped) return;
						const store = await state.db();
						await executeRuleSweep(store, row.ownerId, row.id, config);
					}
				);
				state.jobs.push(job);
			}
		} catch (err) {
			console.error('Automation schedule rule:', err instanceof Error ? err.name : 'error');
		}
	}
}

export function startAutomations(db: () => Promise<Db>, { retryFirst = LOAD_AGAIN } = {}): void {
	void stopAutomations();
	if (process.env.YAP_SAMPLE) return;

	const state: SchedulerState = {
		db,
		jobs: [],
		seenSnoozeExpired: new Set(),
		stopped: false,
		loads: 0,
		retryFirst,
		retryWait: retryFirst
	};
	held.yapAutomationScheduler = state;

	state.unsubscribeRecords = onRecordSaved((ev) => {
		if (ev.kind === 'person') {
			emitAutomationEvent(ev.db, {
				kind: ev.created ? 'person.created' : 'person.updated',
				ownerId: ev.ownerId,
				personId: ev.id
			});
			return;
		}
		const t = ev.record as { personId?: string; conversationId?: string; status?: string };
		if (ev.created) {
			emitAutomationEvent(ev.db, {
				kind: 'task.created',
				ownerId: ev.ownerId,
				taskId: ev.id,
				personId: t.personId,
				conversationId: t.conversationId
			});
		} else if (ev.previousStatus && t.status && ev.previousStatus !== t.status) {
			emitAutomationEvent(ev.db, {
				kind: 'task.status_changed',
				ownerId: ev.ownerId,
				taskId: ev.id,
				personId: t.personId,
				conversationId: t.conversationId,
				taskStatusTo: t.status
			});
		}
	});

	void reloadAutomationSchedule();
	state.snoozeTimer = setInterval(async () => {
		if (state.stopped) return;
		try {
			await checkExpiredSnoozes(await db(), state.seenSnoozeExpired);
		} catch {
			// Quiet retry next minute.
		}
	}, 60_000);
	state.snoozeTimer.unref();
	// What was waiting before a restart is in the database, so this picks it up too.
	state.pendingTimer = setInterval(async () => {
		if (state.stopped) return;
		try {
			runPendingSoon(await db());
		} catch {
			// Quiet retry on the next tick.
		}
	}, PENDING_EVERY);
	state.pendingTimer.unref();
}

export async function stopAutomations(): Promise<void> {
	const state = held.yapAutomationScheduler;
	if (!state) return;
	state.stopped = true;
	stopJobs(state);
	clearTimeout(state.loadAgain);
	state.unsubscribeRecords?.();
	if (state.snoozeTimer) clearInterval(state.snoozeTimer);
	if (state.pendingTimer) clearInterval(state.pendingTimer);
	held.yapAutomationScheduler = undefined;
	await drainAutomationEvents();
}

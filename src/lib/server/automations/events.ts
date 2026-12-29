/**
 * Non-blocking, bounded in-process event dispatcher for real-time automation triggers.
 * Serializes events per owner so LLM/decision calls never block Beeper ingest or UI requests.
 */
import { settleOf } from '../../automations/index.ts';
import type { BeeperSender } from '../beeper/send.ts';
import type { Db } from '../db/index.ts';
import { executeRuleForEvent, type AutomationEventPayload } from './executor.ts';
import { deferRun, runDuePending } from './pending.ts';
import { listEnabledRulesParsed } from './store.ts';

const MAX_QUEUED = 200;

type Job = () => Promise<void>;

const held = globalThis as {
	yapAutomationQueue?: Job[];
	yapAutomationDraining?: boolean;
	yapAutomationTurn?: Promise<void>;
	/** Noting what has to wait never queues behind a model that is thinking. */
	yapAutomationNoting?: Promise<void>;
	yapAutomationDue?: boolean;
};

const failed = (what: string) => (err: unknown) =>
	console.error(`${what}:`, err instanceof Error ? err.name : 'error');

type Options = { fetchImpl?: typeof fetch; beeperSender?: BeeperSender };

/** Rules with `settle` only note a new message here; `runDuePending` runs them later. */
async function noteWaiting(db: Db, event: AutomationEventPayload): Promise<void> {
	if (event.kind !== 'message.received') return;
	for (const { row, config } of await listEnabledRulesParsed(db, event.ownerId)) {
		if (row.triggerKinds.includes(event.kind) && settleOf(config)) {
			await deferRun(db, row.id, config, event);
		}
	}
}

async function runNow(db: Db, event: AutomationEventPayload, opts: Options = {}): Promise<void> {
	const rules = await listEnabledRulesParsed(db, event.ownerId);
	for (const { row, config } of rules) {
		if (!row.triggerKinds.includes(event.kind)) continue;
		if (event.kind === 'message.received' && settleOf(config)) continue;
		try {
			await executeRuleForEvent(db, row.id, config, event, opts);
		} catch (err) {
			failed('Automation event error')(err);
		}
	}
}

async function drain(): Promise<void> {
	const queue = (held.yapAutomationQueue ??= []);
	if (held.yapAutomationDraining) return;
	held.yapAutomationDraining = true;
	try {
		while (queue.length) await queue.shift()!().catch(failed('Automation event error'));
	} finally {
		held.yapAutomationDraining = false;
	}
}

function enqueue(job: Job): boolean {
	const queue = (held.yapAutomationQueue ??= []);
	if (queue.length >= MAX_QUEUED) return false;
	queue.push(job);
	// A run already going takes this one too, and its promise is the one to wait on.
	if (!held.yapAutomationDraining) held.yapAutomationTurn = drain();
	return true;
}

/**
 * Enqueues an automation event asynchronously. Never throws and never runs in `YAP_SAMPLE` mode.
 */
export function emitAutomationEvent(db: Db, event: AutomationEventPayload): void {
	if (process.env.YAP_SAMPLE) return;
	if (event.kind === 'message.received') {
		held.yapAutomationNoting = (held.yapAutomationNoting ?? Promise.resolve())
			.then(() => noteWaiting(db, event))
			.catch(failed('Automation pending note'));
	}
	enqueue(() => runNow(db, event));
}

/** Queues the waiting runs that are due, behind whatever is running. */
export function runPendingSoon(db: Db): void {
	if (process.env.YAP_SAMPLE || held.yapAutomationDue) return;
	held.yapAutomationDue = enqueue(async () => {
		try {
			await runDuePending(db);
		} finally {
			held.yapAutomationDue = false;
		}
	});
}

/** Runs an event synchronously (used by tests). */
export async function dispatchAutomationEventNow(
	db: Db,
	event: AutomationEventPayload,
	fetchImpl?: typeof fetch,
	beeperSender?: BeeperSender
): Promise<void> {
	await noteWaiting(db, event);
	await runNow(db, event, { fetchImpl, beeperSender });
}

/** Waits briefly for any in-flight event work during graceful shutdown. */
export async function drainAutomationEvents(patienceMs = 5_000): Promise<void> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		Promise.all([held.yapAutomationNoting, held.yapAutomationTurn]),
		new Promise((done) => (timer = setTimeout(done, patienceMs)))
	]);
	clearTimeout(timer);
}

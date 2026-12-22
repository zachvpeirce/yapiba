/**
 * Non-blocking, bounded in-process event dispatcher for real-time automation triggers.
 * Serializes events per owner so LLM/decision calls never block Beeper ingest or UI requests.
 */
import type { BeeperSender } from '../beeper/send.ts';
import type { Db } from '../db/index.ts';
import { executeRuleForEvent, type AutomationEventPayload } from './executor.ts';
import { listEnabledRulesParsed } from './store.ts';

const MAX_QUEUED = 200;

type Queued = { db: Db; event: AutomationEventPayload };

const held = globalThis as {
	yapAutomationQueue?: Queued[];
	yapAutomationDraining?: boolean;
	yapAutomationTurn?: Promise<void>;
};

async function processOne(db: Db, event: AutomationEventPayload): Promise<void> {
	const rules = await listEnabledRulesParsed(db, event.ownerId);
	for (const { row, config } of rules) {
		if (!row.triggerKinds.includes(event.kind)) continue;
		try {
			await executeRuleForEvent(db, row.id, config, event);
		} catch (err) {
			console.error('Automation event error:', err instanceof Error ? err.name : 'error');
		}
	}
}

async function drain(): Promise<void> {
	const queue = (held.yapAutomationQueue ??= []);
	if (held.yapAutomationDraining) return;
	held.yapAutomationDraining = true;
	try {
		while (queue.length) {
			const next = queue.shift()!;
			await processOne(next.db, next.event);
		}
	} finally {
		held.yapAutomationDraining = false;
	}
}

/**
 * Enqueues an automation event asynchronously. Never throws and never runs in `YAP_SAMPLE` mode.
 */
export function emitAutomationEvent(db: Db, event: AutomationEventPayload): void {
	if (process.env.YAP_SAMPLE) return;
	const queue = (held.yapAutomationQueue ??= []);
	if (queue.length >= MAX_QUEUED) return;
	queue.push({ db, event });
	held.yapAutomationTurn = drain();
}

/** Runs an event synchronously (used by tests). */
export async function dispatchAutomationEventNow(
	db: Db,
	event: AutomationEventPayload,
	fetchImpl?: typeof fetch,
	beeperSender?: BeeperSender
): Promise<void> {
	const rules = await listEnabledRulesParsed(db, event.ownerId);
	for (const { row, config } of rules) {
		if (!row.triggerKinds.includes(event.kind)) continue;
		await executeRuleForEvent(db, row.id, config, event, { fetchImpl, beeperSender });
	}
}

/** Waits briefly for any in-flight event work during graceful shutdown. */
export async function drainAutomationEvents(patienceMs = 5_000): Promise<void> {
	if (!held.yapAutomationTurn) return;
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		held.yapAutomationTurn,
		new Promise((done) => (timer = setTimeout(done, patienceMs)))
	]);
	clearTimeout(timer);
}

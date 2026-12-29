/**
 * Runs that wait: a `message.received` rule with `settle` keeps one row a chat, moved on by each
 * new message, and runs once they have been quiet long enough and you have not replied.
 */
import { and, asc, eq, lte } from 'drizzle-orm';
import {
	hasOutboundSendStep,
	parseAutomationYaml,
	settleOf,
	triggersOf,
	type AutomationConfig
} from '../../automations/index.ts';
import type { BeeperSender } from '../beeper/send.ts';
import type { Db } from '../db/index.ts';
import { automationPending, automationRule } from '../db/schema.ts';
import { repliedSince } from '../messages.ts';
import { executeRuleForEvent, type AutomationEventPayload } from './executor.ts';

type Timing = { settle: number; maxWait?: number };
type Row = typeof automationPending.$inferSelect;

const dueAt = (firstAt: Date, latestAt: Date, { settle, maxWait }: Timing) =>
	new Date(
		Math.min(
			latestAt.getTime() + settle,
			maxWait ? firstAt.getTime() + maxWait : Number.POSITIVE_INFINITY
		)
	);

const sameRun = (row: Pick<Row, 'ownerId' | 'ruleId' | 'conversationId'>) =>
	and(
		eq(automationPending.ownerId, row.ownerId),
		eq(automationPending.ruleId, row.ruleId),
		eq(automationPending.conversationId, row.conversationId)
	);

/** Notes that a rule has this message to run for, once the chat has settled. */
export async function deferRun(
	db: Db,
	ruleId: string,
	config: AutomationConfig,
	event: AutomationEventPayload
): Promise<void> {
	const timing = settleOf(config);
	const { ownerId, conversationId, message } = event;
	if (!timing || !conversationId || !message) return;
	// Messages read together come in any order, and you may have answered some already.
	if (await repliedSince(db, ownerId, conversationId, message.at)) return;

	const key = { ownerId, ruleId, conversationId };
	const [had] = await db.select().from(automationPending).where(sameRun(key));
	// What you have answered since no longer counts towards `maxWait`.
	const kept =
		had && !(await repliedSince(db, ownerId, conversationId, had.firstAt)) ? had : undefined;
	const firstAt = kept && kept.firstAt < message.at ? kept.firstAt : message.at;
	const newest = !kept || message.at >= kept.latestAt;
	const latestAt = newest ? message.at : kept.latestAt;
	const values = {
		firstAt,
		latestAt,
		message: newest
			? { id: message.id, channel: message.channel, hasAttachments: message.hasAttachments }
			: kept.message,
		dueAt: dueAt(firstAt, latestAt, timing),
		updatedAt: new Date()
	};
	await db
		.insert(automationPending)
		.values({ ...key, ...values })
		.onConflictDoUpdate({
			target: [
				automationPending.ownerId,
				automationPending.ruleId,
				automationPending.conversationId
			],
			set: values
		});
}

/** The rule as it stands now, if it is still on and still hears new messages. */
async function ruleFor(db: Db, row: Row): Promise<AutomationConfig | undefined> {
	const [rule] = await db
		.select({ yaml: automationRule.yaml })
		.from(automationRule)
		.where(
			and(
				eq(automationRule.ownerId, row.ownerId),
				eq(automationRule.id, row.ruleId),
				eq(automationRule.enabled, true)
			)
		);
	const parsed = rule && parseAutomationYaml(rule.yaml);
	if (!parsed?.ok) return undefined;
	return triggersOf(parsed.config).some((t) => t.kind === 'message.received')
		? parsed.config
		: undefined;
}

async function runOne(
	db: Db,
	row: Row,
	opts: { fetchImpl?: typeof fetch; beeperSender?: BeeperSender; now: Date }
) {
	const config = await ruleFor(db, row);
	const drop = () => db.delete(automationPending).where(sameRun(row));
	if (!config || (await repliedSince(db, row.ownerId, row.conversationId, row.latestAt))) {
		await drop();
		return;
	}
	// A rule that sends is taken off first: a crash part way must never send twice. Others are
	// kept until they have run, so a restart runs them again.
	const sends = hasOutboundSendStep(config.steps);
	if (sends) await drop();
	await executeRuleForEvent(
		db,
		row.ruleId,
		config,
		{
			kind: 'message.received',
			ownerId: row.ownerId,
			conversationId: row.conversationId,
			message: { ...row.message, at: row.latestAt, fromMe: false, reaction: false }
		},
		opts
	);
	if (sends) return;

	const [after] = await db.select().from(automationPending).where(sameRun(row));
	if (!after) return;
	if (after.latestAt.getTime() === row.latestAt.getTime()) {
		await drop();
		return;
	}
	// They wrote while it ran: the next run starts its wait from there.
	const timing = settleOf(config);
	if (!timing) return void (await drop());
	await db
		.update(automationPending)
		.set({
			firstAt: after.latestAt,
			dueAt: dueAt(after.latestAt, after.latestAt, timing),
			updatedAt: new Date()
		})
		.where(sameRun(row));
}

/** Runs everything that has waited long enough, one at a time. */
export async function runDuePending(
	db: Db,
	{
		now = new Date(),
		...opts
	}: { now?: Date; fetchImpl?: typeof fetch; beeperSender?: BeeperSender } = {}
): Promise<void> {
	const due = await db
		.select()
		.from(automationPending)
		.where(lte(automationPending.dueAt, now))
		.orderBy(asc(automationPending.dueAt));
	for (const row of due) {
		try {
			await runOne(db, row, { ...opts, now });
		} catch (error) {
			// The row stays, so it is tried again.
			console.error('Automation pending run:', error instanceof Error ? error.name : 'error');
		}
	}
}

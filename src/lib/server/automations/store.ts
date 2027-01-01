/**
 * Persistence for YAML automation rules and bounded run traces (30-day retention).
 */
import { and, asc, desc, eq, gte, lt } from 'drizzle-orm';
import {
	AUTOMATION_BLUEPRINTS,
	nextScheduledRun,
	parseAutomationYaml,
	summarizeAutomation,
	tiersNamed,
	triggersOf,
	type AutomationConfig
} from '../../automations/index.ts';
import { dayKey } from '../../rules.ts';
import { tierNames } from '../../tiers.ts';
import type { Db } from '../db/index.ts';
import {
	automationPending,
	automationRule,
	automationRun,
	type AutomationStepTrace
} from '../db/schema.ts';
import { loadTiers } from '../tiers.ts';

export const KEEP_RUN_DAYS = 30;

export class RuleError extends Error {}

export type RuleView = {
	id: string;
	name: string;
	enabled: boolean;
	yaml: string;
	triggerKinds: string[];
	summary: string;
	nextRunAt: Date | null;
	sortOrder: number;
	lastRunAt: Date | null;
	lastStatus: 'ok' | 'skipped' | 'error' | 'capped' | null;
	lastError: string | null;
	createdAt: Date;
	updatedAt: Date;
};

export type RunView = {
	id: string;
	ruleId: string;
	triggerKind: string;
	targetKind: 'person' | 'conversation' | 'task' | 'sweep';
	targetId: string | null;
	targetLabel: string | null;
	reason: string | null;
	status: 'ok' | 'skipped' | 'error' | 'capped';
	dryRun: boolean;
	stepsTrace: AutomationStepTrace[];
	error: string | null;
	startedAt: Date;
	finishedAt: Date | null;
};

function toRuleView(row: typeof automationRule.$inferSelect, now = new Date()): RuleView {
	const parsed = parseAutomationYaml(row.yaml);
	return {
		id: row.id,
		name: row.name,
		enabled: row.enabled,
		yaml: row.yaml,
		triggerKinds: row.triggerKinds,
		summary: parsed.ok ? summarizeAutomation(parsed.config) : 'Invalid YAML configuration',
		nextRunAt: parsed.ok && row.enabled ? nextScheduledRun(parsed.config, now) : null,
		sortOrder: row.sortOrder,
		lastRunAt: row.lastRunAt,
		lastStatus: row.lastStatus,
		lastError: row.lastError,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

export async function listRules(db: Db, ownerId: string, now = new Date()): Promise<RuleView[]> {
	const rows = await db
		.select()
		.from(automationRule)
		.where(eq(automationRule.ownerId, ownerId))
		.orderBy(asc(automationRule.sortOrder), asc(automationRule.createdAt));
	return rows.map((r) => toRuleView(r, now));
}

export async function getRule(
	db: Db,
	ownerId: string,
	id: string,
	now = new Date()
): Promise<RuleView | null> {
	const [row] = await db
		.select()
		.from(automationRule)
		.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.id, id)));
	return row ? toRuleView(row, now) : null;
}

export async function listEnabledRulesParsed(
	db: Db,
	ownerId: string
): Promise<{ row: typeof automationRule.$inferSelect; config: AutomationConfig }[]> {
	const rows = await db
		.select()
		.from(automationRule)
		.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.enabled, true)))
		.orderBy(asc(automationRule.sortOrder), asc(automationRule.createdAt));
	const out: { row: typeof automationRule.$inferSelect; config: AutomationConfig }[] = [];
	for (const row of rows) {
		const parsed = parseAutomationYaml(row.yaml);
		if (parsed.ok) out.push({ row, config: parsed.config });
	}
	return out;
}

/** Parses a rule about to be saved, refusing a tier you do not have. */
async function checked(db: Db, ownerId: string, yaml: string): Promise<AutomationConfig> {
	const parsed = parseAutomationYaml(yaml);
	if (!parsed.ok) throw new RuleError(parsed.error);
	const known = tierNames(await loadTiers(db, ownerId));
	const unknown = tiersNamed(parsed.config).find((t) => !known.includes(t));
	if (unknown) {
		throw new RuleError(`There is no tier called “${unknown}”. Your tiers: ${known.join(', ')}.`);
	}
	return parsed.config;
}

export async function createRule(
	db: Db,
	ownerId: string,
	input: { yaml: string; enabled?: boolean; id?: string }
): Promise<RuleView> {
	const config = await checked(db, ownerId, input.yaml);
	const triggerKinds = [...new Set(triggersOf(config).map((t) => t.kind))];
	const id = input.id?.trim() || `rule-${crypto.randomUUID().slice(0, 12)}`;
	const [row] = await db
		.insert(automationRule)
		.values({
			ownerId,
			id,
			name: config.name,
			enabled: input.enabled ?? false,
			yaml: input.yaml,
			triggerKinds
		})
		.returning();
	return toRuleView(row);
}

export async function updateRule(
	db: Db,
	ownerId: string,
	id: string,
	patch: { yaml?: string; enabled?: boolean; sortOrder?: number }
): Promise<RuleView | null> {
	const set: Partial<typeof automationRule.$inferInsert> = { updatedAt: new Date() };
	if (patch.yaml !== undefined) {
		const config = await checked(db, ownerId, patch.yaml);
		set.yaml = patch.yaml;
		set.name = config.name;
		set.triggerKinds = [...new Set(triggersOf(config).map((t) => t.kind))];
	}
	if (patch.enabled !== undefined) set.enabled = patch.enabled;
	if (patch.sortOrder !== undefined) set.sortOrder = patch.sortOrder;

	const [row] = await db
		.update(automationRule)
		.set(set)
		.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.id, id)))
		.returning();
	return row ? toRuleView(row) : null;
}

export async function removeRule(db: Db, ownerId: string, id: string): Promise<boolean> {
	await db
		.delete(automationRun)
		.where(and(eq(automationRun.ownerId, ownerId), eq(automationRun.ruleId, id)));
	await db
		.delete(automationPending)
		.where(and(eq(automationPending.ownerId, ownerId), eq(automationPending.ruleId, id)));
	const rows = await db
		.delete(automationRule)
		.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.id, id)))
		.returning({ id: automationRule.id });
	return rows.length > 0;
}

let lastPrune = 0;

export async function recordRun(
	db: Db,
	ownerId: string,
	entry: {
		id?: string;
		reason?: string;
		ruleId: string;
		triggerKind: string;
		targetKind: 'person' | 'conversation' | 'task' | 'sweep';
		targetId?: string;
		targetLabel?: string;
		status: 'ok' | 'skipped' | 'error' | 'capped';
		dryRun: boolean;
		stepsTrace: AutomationStepTrace[];
		error?: string;
		startedAt: Date;
		finishedAt: Date;
	}
): Promise<string> {
	const id = entry.id ?? crypto.randomUUID();
	await db.insert(automationRun).values({
		id,
		ownerId,
		ruleId: entry.ruleId,
		triggerKind: entry.triggerKind,
		targetKind: entry.targetKind,
		targetId: entry.targetId ?? null,
		targetLabel: entry.targetLabel?.slice(0, 120) ?? null,
		reason: entry.reason?.slice(0, 200) ?? null,
		status: entry.status,
		dryRun: entry.dryRun,
		stepsTrace: entry.stepsTrace,
		error: entry.error?.slice(0, 300) ?? null,
		startedAt: entry.startedAt,
		finishedAt: entry.finishedAt
	});

	if (!entry.dryRun) {
		await db
			.update(automationRule)
			.set({
				lastRunAt: entry.finishedAt,
				lastStatus: entry.status,
				lastError: entry.error?.slice(0, 300) ?? null,
				updatedAt: new Date()
			})
			.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.id, entry.ruleId)));
	}

	if (Date.now() - lastPrune > 3_600_000) {
		lastPrune = Date.now();
		pruneOldRuns(db).catch(() => (lastPrune = 0));
	}
	return id;
}

const toRunView = (r: typeof automationRun.$inferSelect): RunView => ({
	id: r.id,
	ruleId: r.ruleId,
	triggerKind: r.triggerKind,
	targetKind: r.targetKind,
	targetId: r.targetId,
	targetLabel: r.targetLabel,
	reason: r.reason,
	status: r.status,
	dryRun: r.dryRun,
	stepsTrace: r.stepsTrace,
	error: r.error,
	startedAt: r.startedAt,
	finishedAt: r.finishedAt
});

const ofRule = (ownerId: string, ruleId: string) =>
	and(eq(automationRun.ownerId, ownerId), eq(automationRun.ruleId, ruleId));

export async function listRuns(
	db: Db,
	ownerId: string,
	ruleId: string,
	limit = 30
): Promise<RunView[]> {
	const rows = await db
		.select()
		.from(automationRun)
		.where(ofRule(ownerId, ruleId))
		.orderBy(desc(automationRun.startedAt))
		.limit(Math.min(limit, 100));
	return rows.map(toRunView);
}

/** Nothing once it has been pruned, or its rule removed. */
export async function getRun(
	db: Db,
	ownerId: string,
	ruleId: string,
	id: string
): Promise<RunView | null> {
	const [row] = await db
		.select()
		.from(automationRun)
		.where(and(ofRule(ownerId, ruleId), eq(automationRun.id, id)));
	return row ? toRunView(row) : null;
}

/** Counts how many non-dry-run `ok` executions a rule has completed today (home time zone). */
export async function countRuleRunsToday(
	db: Db,
	ownerId: string,
	ruleId: string,
	now = new Date()
): Promise<number> {
	const today = dayKey(now);
	// Fetch last 36 hours to safely cover home-time-zone days across DST shifts.
	const since = new Date(now.getTime() - 36 * 3_600_000);
	const rows = await db
		.select({
			startedAt: automationRun.startedAt,
			status: automationRun.status,
			dryRun: automationRun.dryRun
		})
		.from(automationRun)
		.where(
			and(
				eq(automationRun.ownerId, ownerId),
				eq(automationRun.ruleId, ruleId),
				gte(automationRun.startedAt, since)
			)
		);
	return rows.filter((r) => !r.dryRun && r.status === 'ok' && dayKey(r.startedAt) === today).length;
}

export async function pruneOldRuns(db: Db, now = new Date()): Promise<void> {
	const cutoff = new Date(now.getTime() - KEEP_RUN_DAYS * 86_400_000);
	await db.delete(automationRun).where(lt(automationRun.startedAt, cutoff));
}

/** Seeds 3 representative starter YAML rules once in `dev:sample` mode so the Rules screen is immediately testable. */
export async function seedSampleRules(db: Db, ownerId: string): Promise<void> {
	const existing = await db
		.select({ id: automationRule.id })
		.from(automationRule)
		.where(eq(automationRule.ownerId, ownerId))
		.limit(1);
	if (existing.length) return;
	const picks = [
		{ bp: AUTOMATION_BLUEPRINTS[0], enabled: true },
		{ bp: AUTOMATION_BLUEPRINTS[1], enabled: true },
		{ bp: AUTOMATION_BLUEPRINTS[5], enabled: false }
	];
	for (const { bp, enabled } of picks) {
		await createRule(db, ownerId, { id: `sample-${bp.id}`, yaml: bp.yaml, enabled });
	}
}

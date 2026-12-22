/**
 * The owner's tiers. Saving a rename or a removal also moves the people, waiting tier proposals
 * and automation rules that named the old tier, so nothing is left pointing at nothing.
 */
import { and, eq, sql } from 'drizzle-orm';
import { isMap, isScalar, isSeq, parseDocument, visit, type Scalar } from 'yaml';
import { EARLIER_TIER_DAYS } from '../automations/schema.ts';
import { DEFAULT_TIERS, tierSettingsSchema, type TierSettings } from '../tiers.ts';
import type { Db } from './db/index.ts';
import { createRule } from './automations/store.ts';
import { automationRule, person, task, tierSetting } from './db/schema.ts';

export class TierError extends Error {}

export async function loadTiers(db: Db, ownerId: string): Promise<TierSettings> {
	const [row] = await db.select().from(tierSetting).where(eq(tierSetting.ownerId, ownerId));
	const parsed = row && tierSettingsSchema.safeParse(row.data);
	if (row && parsed?.success) await moveAlertsToRule(db, ownerId, row.data).catch(() => {});
	return parsed?.success ? parsed.data : DEFAULT_TIERS;
}

/** The rule that stands in for the old "Priority alerts" tier setting. */
export const priorityRuleYaml = (tiers: string[]) =>
	`# Marks messages from these tiers as priority, which "priority only" alerts follow.
name: Priority people
description: Mark new messages from your closest tiers as priority.
on:
  kind: message.received
when:
  tiers:
${tiers.map((name) => `    - ${JSON.stringify(name)}`).join('\n')}
  conversationKind: direct
steps:
  - action: conversation.flag
    priority: true
`;

const moving = new Set<string>();

/**
 * Tiers used to carry a "priority alerts" box. A saved list that still has it gets one rule with
 * the same tiers (on, so alerts keep working), and then the box is dropped from what is stored.
 */
async function moveAlertsToRule(db: Db, ownerId: string, stored: unknown) {
	const tiers = (stored as { tiers?: { name?: unknown; alerts?: unknown }[] } | null)?.tiers;
	if (!Array.isArray(tiers) || !tiers.some((t) => 'alerts' in t) || moving.has(ownerId)) return;
	moving.add(ownerId);
	try {
		const names = tiers.filter((t) => t.alerts === true && typeof t.name === 'string');
		if (names.length)
			await createRule(db, ownerId, {
				yaml: priorityRuleYaml(names.map((t) => t.name as string)),
				enabled: true
			});
		const cleaned = {
			...(stored as object),
			tiers: tiers.map(({ alerts: _gone, ...rest }) => rest)
		};
		await db.update(tierSetting).set({ data: cleaned }).where(eq(tierSetting.ownerId, ownerId));
	} finally {
		moving.delete(ownerId);
	}
}

/** Rewrites tier names in a rule's `tier`, `tiers` and CEL conditions, keeping its comments. */
export function renameInRule(yaml: string, moves: Record<string, string>): string {
	const doc = parseDocument(yaml);
	if (doc.errors.length) return yaml;
	let changed = false;
	const swap = (node: unknown) => {
		if (!isScalar(node) || typeof node.value !== 'string') return;
		const next = moves[node.value];
		if (next === undefined) return;
		node.value = next;
		changed = true;
	};
	// One pass over each quoted string, so two tiers can swap names.
	const inExpression = (node: Scalar) => {
		if (typeof node.value !== 'string') return;
		const next = node.value.replace(/(["'])((?:(?!\1).)*)\1/g, (all, quote: string, name) =>
			Object.hasOwn(moves, name) ? `${quote}${moves[name]}${quote}` : all
		);
		if (next === node.value) return;
		node.value = next;
		changed = true;
	};
	visit(doc, {
		Pair(_, pair) {
			const key = isScalar(pair.key) ? pair.key.value : undefined;
			// An older rule's intervals were tied to the old names, so they are written out.
			if (
				key === 'useTierDefault' &&
				isScalar(pair.value) &&
				pair.value.value === true &&
				Object.keys(moves).some((n) => Object.hasOwn(EARLIER_TIER_DAYS, n))
			) {
				changed = true;
				const days = Object.entries(EARLIER_TIER_DAYS).map(([n, d]) => [moves[n] ?? n, d]);
				return doc.createPair('byTier', Object.fromEntries(days));
			}
			if (key === 'byTier' && isMap(pair.value)) {
				for (const item of pair.value.items) {
					const name = isScalar(item.key) ? String(item.key.value) : '';
					if (!Object.hasOwn(moves, name)) continue;
					// Two tiers merged: the one already listed keeps its days.
					item.key = doc.createNode(moves[name]);
					changed = true;
				}
				const seen = new Set<string>();
				pair.value.items = pair.value.items.filter((item) => {
					const name = String(isScalar(item.key) ? item.key.value : item.key);
					return !seen.has(name) && !!seen.add(name);
				});
			}
			if (key === 'tier') swap(pair.value);
			else if (key === 'tiers' && isSeq(pair.value)) pair.value.items.forEach(swap);
			else if ((key === 'expr' || key === 'if') && isScalar(pair.value)) inExpression(pair.value);
			else if (key === 'values' && isMap(pair.value)) {
				for (const item of pair.value.items) if (isScalar(item.value)) inExpression(item.value);
			}
		}
	});
	return changed ? doc.toString({ lineWidth: 0 }) : yaml;
}

/**
 * `moves` maps every old name that is going away (renamed or removed) to the tier its people go
 * to. A tier missing from the new list without a move is refused.
 */
export async function saveTiers(
	db: Db,
	ownerId: string,
	input: unknown,
	moves: Record<string, string> = {}
): Promise<{ settings: TierSettings; movedPeople: number; changedRules: number }> {
	const parsed = tierSettingsSchema.safeParse(input);
	if (!parsed.success) throw new TierError(parsed.error.issues[0].message);
	const settings = parsed.data;
	const names = new Set(settings.tiers.map((t) => t.name));
	const before = await loadTiers(db, ownerId);

	const real: Record<string, string> = {};
	for (const [from, to] of Object.entries(moves)) {
		if (from === to) continue;
		if (!names.has(to)) throw new TierError(`There is no tier called ${to} to move people to.`);
		real[from] = to;
	}
	for (const t of before.tiers) {
		if (!names.has(t.name) && !real[t.name])
			throw new TierError(`Choose where the people in ${t.name} should go.`);
	}

	let movedPeople = 0;
	let changedRules = 0;
	await db.transaction(async (tx) => {
		await tx
			.insert(tierSetting)
			.values({ ownerId, data: settings })
			.onConflictDoUpdate({
				target: tierSetting.ownerId,
				set: { data: settings, updatedAt: sql`now()` }
			});
		if (!Object.keys(real).length) return;

		// Versions go up, so a screen holding the old name reloads instead of saving over this.
		for (const row of await tx.select().from(person).where(eq(person.ownerId, ownerId))) {
			const data = row.data as { tier: string };
			if (!Object.hasOwn(real, data.tier)) continue;
			await tx
				.update(person)
				.set({
					data: { ...data, tier: real[data.tier] },
					version: row.version + 1,
					updatedAt: sql`now()`
				})
				.where(and(eq(person.ownerId, ownerId), eq(person.id, row.id)));
			movedPeople++;
		}
		for (const row of await tx.select().from(task).where(eq(task.ownerId, ownerId))) {
			const data = row.data as { proposal?: { tier?: string }; title: string };
			const old = data.proposal?.tier;
			if (old === undefined || !Object.hasOwn(real, old)) continue;
			await tx
				.update(task)
				.set({
					data: {
						...data,
						title: data.title.replace(old, real[old]),
						proposal: { ...data.proposal, tier: real[old] }
					},
					version: row.version + 1,
					updatedAt: sql`now()`
				})
				.where(and(eq(task.ownerId, ownerId), eq(task.id, row.id)));
		}
		for (const row of await tx
			.select()
			.from(automationRule)
			.where(eq(automationRule.ownerId, ownerId))) {
			const yaml = renameInRule(row.yaml, real);
			if (yaml === row.yaml) continue;
			await tx
				.update(automationRule)
				.set({ yaml, updatedAt: new Date() })
				.where(and(eq(automationRule.ownerId, ownerId), eq(automationRule.id, row.id)));
			changedRules++;
		}
	});
	return { settings, movedPeople, changedRules };
}

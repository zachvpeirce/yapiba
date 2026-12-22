/**
 * Declarative rule schema, validator, plain-English summarizer, and live read-only
 * dry-run evaluator (authored inline or via MCP agents).
 */
import { z } from 'zod';
import { displayName } from './contact.ts';
import { nextBirthday } from './people.ts';
import { isActive, unarchived } from './rules.ts';
import { type Person, type Priority, type Task, type TaskType } from './types.ts';

export const ruleConfigSchema = z.object({
	name: z.string().trim().min(1, 'Give the rule a name').max(120),
	trigger: z.discriminatedUnion('kind', [
		z.object({
			kind: z.literal('quiet_days'),
			days: z.number().int().min(1).max(3650)
		}),
		z.object({
			kind: z.literal('waiting_days'),
			days: z.number().int().min(1).max(365)
		}),
		z.object({
			kind: z.literal('birthday_within_days'),
			days: z.number().int().min(0).max(90)
		})
	]),
	when: z
		.object({
			tiers: z.array(z.string()).optional(),
			channels: z.array(z.string().trim().min(1).max(80)).optional(),
			includeLabels: z.array(z.string().min(1)).optional(),
			excludeLabels: z.array(z.string().min(1)).optional(),
			excludeDoNotContact: z.boolean().default(true)
		})
		.default({ excludeDoNotContact: true }),
	then: z.discriminatedUnion('action', [
		z.object({
			action: z.literal('create_task'),
			taskType: z.enum(['follow-up', 'reach-out', 'own']),
			priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
			title: z.string().trim().min(1).max(200),
			opener: z.string().trim().max(500).optional()
		}),
		z.object({
			action: z.literal('propose_draft'),
			agent: z.string().trim().min(1).max(80).default('drafting'),
			instruction: z.string().trim().min(1).max(400)
		}),
		z.object({
			action: z.literal('propose_note'),
			agent: z.string().trim().min(1).max(80).default('general'),
			instruction: z.string().trim().min(1).max(400)
		}),
		z.object({
			action: z.literal('send_message'),
			text: z.string().trim().min(1).max(2000)
		})
	])
});

export type RuleConfig = z.infer<typeof ruleConfigSchema>;

export type StoredRule = {
	id: string;
	enabled: boolean;
	config: RuleConfig;
};

export type DryRunMatch = {
	id: string;
	name: string;
	reason: string;
	previewAction: string;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Parses and validates raw JSON config text, returning either a valid RuleConfig or friendly errors. */
export function parseRuleConfig(
	raw: string
): { ok: true; config: RuleConfig } | { ok: false; error: string } {
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (err) {
		return {
			ok: false,
			error: `Invalid JSON: ${err instanceof Error ? err.message : 'check syntax'}`
		};
	}

	const result = ruleConfigSchema.safeParse(parsed);
	if (!result.success) {
		const first = result.error.issues[0];
		const path = first.path.length ? `${first.path.join('.')}: ` : '';
		return { ok: false, error: `${path}${first.message}` };
	}
	return { ok: true, config: result.data };
}

/** Formats a config as clean 2-space indented JSON for the inline editor. */
export function formatRuleConfig(config: RuleConfig): string {
	return JSON.stringify(config, null, 2);
}

/** One-line plain-English summary derived directly from the declarative config. */
export function summarizeRule(config: RuleConfig): string {
	const trigger =
		config.trigger.kind === 'quiet_days'
			? `Quiet ${config.trigger.days}+ days`
			: config.trigger.kind === 'waiting_days'
				? `Waiting ${config.trigger.days}+ days`
				: `Birthday within ${config.trigger.days}d`;

	const scope = config.when.tiers?.length ? config.when.tiers.join(' / ') : 'Any tier';

	const action =
		config.then.action === 'create_task'
			? `Create ${config.then.priority.toLowerCase()}-priority ${config.then.taskType} task`
			: config.then.action === 'propose_draft'
				? `Ask ${config.then.agent} agent to propose draft`
				: config.then.action === 'propose_note'
					? `Ask ${config.then.agent} agent to propose note`
					: 'Send message';

	return `${trigger} · ${scope} → ${action}`;
}

function interpolate(template: string, who: Person): string {
	const full = displayName(who);
	const first = who.name.given || full;
	return template.replaceAll('{{name}}', full).replaceAll('{{firstName}}', first);
}

/** Read-only dry-run against current people, tasks, and lastContact timestamps. */
export function dryRunRule(
	config: RuleConfig,
	people: Person[],
	tasks: Task[],
	lastContact: Record<string, Date>,
	now: Date
): DryRunMatch[] {
	const activeTasks = unarchived(tasks, people).filter((t) => isActive(t, now));
	const matches: DryRunMatch[] = [];

	for (const p of people) {
		if (p.archivedAt) continue;
		if (config.when.excludeDoNotContact && p.doNotContact) continue;
		if (config.when.tiers?.length && !config.when.tiers.includes(p.tier)) continue;
		if (
			config.when.channels?.length &&
			!p.identities.some((i) => config.when.channels!.includes(i.channel))
		) {
			continue;
		}
		if (
			config.when.includeLabels?.length &&
			!config.when.includeLabels.some((l) => p.labels.includes(l))
		) {
			continue;
		}
		if (
			config.when.excludeLabels?.length &&
			config.when.excludeLabels.some((l) => p.labels.includes(l))
		) {
			continue;
		}

		let reason: string | undefined;
		if (config.trigger.kind === 'quiet_days') {
			const last = lastContact[p.id];
			if (!last) continue;
			const quietDays = Math.floor((now.getTime() - last.getTime()) / DAY_MS);
			if (quietDays >= config.trigger.days) reason = `${quietDays}d since last contact`;
		} else if (config.trigger.kind === 'waiting_days') {
			const waiting = activeTasks.find(
				(t) =>
					t.personId === p.id &&
					(t.type === 'reply' || t.type === 'follow-up') &&
					now.getTime() - t.since.getTime() >= config.trigger.days * DAY_MS
			);
			if (waiting) {
				const age = Math.max(1, Math.floor((now.getTime() - waiting.since.getTime()) / DAY_MS));
				reason = `Open ${waiting.type} task waiting ${age}d`;
			}
		} else if (config.trigger.kind === 'birthday_within_days') {
			if (!p.birthday) continue;
			const b = nextBirthday(p.birthday, now);
			if (b.inDays <= config.trigger.days) {
				reason = b.inDays === 0 ? 'Birthday is today' : `Birthday in ${b.inDays}d`;
			}
		}

		if (!reason) continue;

		const previewAction =
			config.then.action === 'create_task'
				? `Task (${config.then.priority as Priority} · ${config.then.taskType as TaskType}): “${interpolate(config.then.title, p)}”`
				: config.then.action === 'propose_draft'
					? `Draft proposal (${config.then.agent}): ${config.then.instruction}`
					: config.then.action === 'propose_note'
						? `Note proposal (${config.then.agent}): ${config.then.instruction}`
						: `Send message: “${interpolate(config.then.text, p)}”`;

		matches.push({ id: p.id, name: displayName(p), reason, previewAction });
	}

	return matches;
}

/** Starter blueprints users (or MCP agents) can copy and customize. */
export const RULE_BLUEPRINTS: RuleConfig[] = [
	{
		name: 'Keep in touch',
		trigger: { kind: 'quiet_days', days: 60 },
		when: { excludeDoNotContact: true },
		then: {
			action: 'create_task',
			taskType: 'reach-out',
			priority: 'Medium',
			title: 'Say hi to {{firstName}}',
			opener: 'Hi {{firstName}}, you came to mind. How have things been?'
		}
	},
	{
		name: 'Birthday heads-up',
		trigger: { kind: 'birthday_within_days', days: 7 },
		when: {
			tiers: ['Inner circle', 'Close'],
			excludeDoNotContact: true
		},
		then: {
			action: 'create_task',
			taskType: 'reach-out',
			priority: 'High',
			title: 'Wish {{firstName}} happy birthday',
			opener: 'Happy early birthday week, {{firstName}}!'
		}
	},
	{
		name: 'Draft reply for close contacts',
		trigger: { kind: 'waiting_days', days: 1 },
		when: {
			tiers: ['Inner circle', 'Close'],
			excludeDoNotContact: true
		},
		then: {
			action: 'propose_draft',
			agent: 'drafting',
			instruction: 'Draft a warm, concise reply keeping any open plans moving.'
		}
	}
];

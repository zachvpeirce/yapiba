/**
 * Declarative YAML automation schema and tier defaults.
 * Pure TypeScript + Zod: runs identically in the browser (live editor validation) and server.
 *
 * Rules may create/update/close/snooze tasks, update contacts and notes, create proposals, save
 * drafts, flag conversations, and explicitly send, schedule, or react to messages through outbox
 * guards (never executed during dry-runs).
 */
import { z } from 'zod';
import { currentStatus } from '../rules.ts';

/** What `useTierDefault: true` still means, so a rule saved before `byTier` keeps working. */
export const EARLIER_TIER_DAYS: Record<string, number> = {
	'Inner circle': 14,
	Close: 30,
	Friend: 60,
	Professional: 90,
	Acquaintance: 180
};

/** Hard upper bound on executed steps in a single automation run (prevents runaway pipelines). */
export const MAX_STEPS_PER_RUN = 20;
export const MAX_BRANCH_DEPTH = 4;

// Tier names are yours to edit, so they are checked against your list when a rule is saved.
const tierName = z.string().trim().min(1).max(40);
const short = z.string().trim().min(1).max(200);
const slug = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Use letters, numbers, dots, underscores, or hyphens');
const celExpr = z.string().trim().min(1).max(1000);
const cronString = z.string().trim().min(5).max(120);

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000 } as const;
const DAY = 24 * UNIT_MS.h;
/** `90s`, `5m` or `1h`, in milliseconds. */
export const durationMs = (text: string) =>
	Number(text.slice(0, -1)) * UNIT_MS[text.slice(-1) as keyof typeof UNIT_MS];
const duration = z
	.string()
	.trim()
	.regex(/^[1-9]\d{0,4}[smh]$/, 'Write a time like 90s, 5m or 1h')
	.refine((t) => !(durationMs(t) > DAY), 'At most 24h');

export const triggerSchema = z.discriminatedUnion('kind', [
	// Event-driven triggers (fired asynchronously by server lifecycle hooks; backfill excluded).
	z.object({
		kind: z.literal('message.received'),
		/** Waits until their newest message is this old, and runs once for the chat. */
		settle: duration.optional(),
		/** With `settle`: run this long after their first unanswered message at the latest. */
		maxWait: duration.optional()
	}),
	z.object({ kind: z.literal('message.sent') }),
	z.object({ kind: z.literal('conversation.unlinked') }),
	z.object({ kind: z.literal('person.created') }),
	z.object({ kind: z.literal('person.updated') }),
	z.object({ kind: z.literal('task.created') }),
	z.object({
		kind: z.literal('task.status_changed'),
		to: z.array(z.enum(['todo', 'doing', 'done', 'wont-do'])).optional()
	}),
	z.object({ kind: z.literal('task.snooze_expired') }),

	// Cron & ergonomic sweep triggers (evaluated in the home time zone via croner).
	z.object({
		kind: z.literal('schedule.cron'),
		cron: cronString,
		forEach: z.enum(['people', 'conversations', 'tasks', 'none']).default('none')
	}),
	z.object({
		kind: z.literal('contact.quiet'),
		days: z.number().int().min(1).max(3650).optional(),
		/** Days for each tier. A tier left out is never nudged. */
		byTier: z.record(z.string().min(1).max(40), z.number().int().min(1).max(3650)).optional(),
		/** Older rules: the intervals tiers used to carry (`EARLIER_TIER_DAYS`). */
		useTierDefault: z.boolean().default(false),
		cron: cronString.default('0 8 * * *')
	}),
	z.object({
		kind: z.literal('conversation.waiting'),
		days: z.number().int().min(1).max(365),
		who: z.enum(['them', 'me']).default('me'),
		cron: cronString.default('0 8 * * *')
	}),
	// Every conversation with something said in the last `hours`, for a look back over the day.
	z.object({
		kind: z.literal('conversation.active'),
		hours: z.number().int().min(1).max(168).default(24),
		cron: cronString.default('0 20 * * *')
	}),
	z.object({
		kind: z.literal('person.birthday_soon'),
		days: z.number().int().min(0).max(90),
		cron: cronString.default('0 8 * * *')
	}),
	z.object({
		kind: z.literal('task.expired'),
		days: z.number().int().min(1).max(365).default(14),
		sources: z.array(z.enum(['rule', 'agent', 'manual'])).default(['rule', 'agent']),
		types: z
			.array(z.enum(['reply', 'follow-up', 'reach-out', 'identity', 'own', 'proposal']))
			.default(['reach-out', 'follow-up']),
		cron: cronString.default('0 8 * * *')
	})
]);

export type AutomationTrigger = z.infer<typeof triggerSchema>;

export const whenSchema = z
	.object({
		tiers: z.array(tierName).optional(),
		channels: z.array(z.string().trim().min(1).max(80)).optional(),
		includeLabels: z.array(z.string().trim().min(1).max(120)).optional(),
		excludeLabels: z.array(z.string().trim().min(1).max(120)).optional(),
		excludeDoNotContact: z.boolean().default(true),
		excludeArchived: z.boolean().default(true),
		excludeAutomated: z.boolean().default(false),
		conversationKind: z.enum(['direct', 'group', 'any']).default('any'),
		unansweredOnly: z.boolean().default(false),
		/** Optional CEL boolean expression evaluated against the full rule context. */
		expr: celExpr.optional()
	})
	.default({
		excludeDoNotContact: true,
		excludeArchived: true,
		excludeAutomated: false,
		conversationKind: 'any',
		unansweredOnly: false
	});

export type AutomationWhen = z.infer<typeof whenSchema>;

export const limitsSchema = z
	.object({
		/** Max items this rule may act on per home-time-zone day (e.g. 3 reach-outs/day). */
		perDay: z.number().int().min(1).max(500).optional(),
		/** Deduplication scope shorthand or custom Mustache template key. */
		dedupe: z
			.enum([
				'none',
				'per-person-per-day',
				'per-person-per-month',
				'per-conversation',
				'per-conversation-message',
				'per-last-sent'
			])
			.optional(),
		dedupeKey: z.string().trim().min(1).max(300).optional()
	})
	.optional();

export type AutomationLimits = z.infer<typeof limitsSchema>;

export const decisionQuestionSchema = z.discriminatedUnion('type', [
	z.object({
		type: z.literal('noul'),
		instructions: z.string().trim().min(1).max(2000)
	}),
	z.object({
		type: z.literal('choice'),
		instructions: z.string().trim().min(1).max(2000),
		criteria: z.record(z.string().min(1).max(60), z.string().trim().min(1).max(500))
	})
]);

const stepBase = {
	id: slug.optional(),
	/** Optional CEL boolean condition; step is skipped when false. */
	if: celExpr.optional()
};

const leafStepSchema = z.discriminatedUnion('action', [
	z.object({
		...stepBase,
		action: z.literal('stop'),
		reason: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('set'),
		id: slug,
		/** Map of variable names to CEL expressions or literal values. */
		values: z.record(z.string().min(1).max(60), z.union([z.string(), z.number(), z.boolean()]))
	}),
	z.object({
		...stepBase,
		action: z.literal('agent.run'),
		agent: slug,
		promptOverride: z.string().trim().max(4000).optional(),
		input: z
			.record(z.string().min(1).max(60), z.union([z.string(), z.number(), z.boolean()]))
			.optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('decision.ask'),
		agent: slug,
		preset: z.enum(['reply_triage', 'open_ask', 'message_kind', 'urgency']).optional(),
		questions: z.record(z.string().min(1).max(60), decisionQuestionSchema).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('task.create'),
		taskType: z.enum(['reply', 'follow-up', 'reach-out', 'identity', 'own']),
		priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
		title: short,
		reason: z.string().trim().max(2000).default(''),
		opener: z.string().trim().max(2000).optional(),
		dueOn: z.string().trim().max(60).optional(),
		assignee: slug.default('me'),
		/** Add nothing while an open task of this type is already about them or this chat. */
		unlessOpen: z.boolean().default(false),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('task.close'),
		status: z.enum(['done', 'wont-do']).default('done'),
		types: z
			.array(z.enum(['reply', 'follow-up', 'reach-out', 'identity', 'own', 'proposal']))
			.optional(),
		sources: z.array(z.enum(['rule', 'agent', 'manual'])).optional(),
		reason: z.string().trim().max(500).optional()
	}),
	z
		.object({
			...stepBase,
			action: z.literal('task.snooze'),
			/** How long: a preset, a number of days, or a date (YYYY-MM-DD, may be a template). */
			choice: z.enum(['later', 'tomorrow', 'next-week']).optional(),
			days: z.number().int().min(1).max(365).optional(),
			until: z.string().trim().max(60).optional(),
			/** Come back as soon as they write; next week at the latest unless a time is given. */
			untilReply: z.boolean().optional()
		})
		.refine((s) => s.choice || s.days || s.until || s.untilReply, {
			message: 'Say how long: choice, days, until or untilReply'
		}),
	z.object({
		...stepBase,
		action: z.literal('task.unsnooze')
	}),
	z.object({
		...stepBase,
		action: z.literal('task.update'),
		title: short.optional(),
		reason: z.string().trim().max(2000).optional(),
		priority: z.enum(['High', 'Medium', 'Low']).optional(),
		status: z.enum(['todo', 'doing', 'done', 'wont-do']).transform(currentStatus).optional(),
		assignee: slug.optional(),
		dueOn: z.string().trim().max(60).nullable().optional(),
		opener: z.string().trim().max(2000).nullable().optional(),
		archived: z.boolean().optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('person.update'),
		tier: tierName.optional(),
		about: z.string().trim().max(2000).optional(),
		addLabels: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
		removeLabels: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
		keepInTouchDays: z.number().int().min(0).max(3650).nullable().optional(),
		doNotContact: z.boolean().optional(),
		noReplies: z.boolean().optional(),
		archived: z.boolean().optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('person.note'),
		text: z.string().trim().min(1).max(20_000),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('proposal.create'),
		kind: z.enum(['task', 'note', 'tier']),
		title: short.optional(),
		reason: z.string().trim().max(1000).default(''),
		priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
		opener: z.string().trim().max(2000).optional(),
		note: z.string().trim().max(2000).optional(),
		tier: tierName.optional(),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('draft.save'),
		text: z.string().trim().min(1).max(5000),
		why: z.string().trim().max(1000).default(''),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('conversation.flag'),
		soon: z.enum(['now', 'day']).optional(),
		needsReply: z.boolean().optional(),
		unread: z.boolean().optional(),
		/** Marks it the same way at the message source. Needs `unread` and "Sync read status". */
		sync: z.boolean().optional(),
		/** Marks the newest message as priority, so "priority only" alerts notify. */
		priority: z.boolean().optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('message.send'),
		text: z.string().trim().min(1).max(10_000),
		conversationId: z.string().trim().min(1).max(200).optional(),
		replyToLatest: z.boolean().default(false),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('message.schedule'),
		text: z.string().trim().min(1).max(10_000),
		inMinutes: z.number().int().min(5).max(525_600).optional(),
		at: z.string().trim().min(1).max(100).optional(),
		conversationId: z.string().trim().min(1).max(200).optional(),
		dedupeKey: z.string().trim().max(300).optional()
	}),
	z.object({
		...stepBase,
		action: z.literal('message.react'),
		reaction: z.string().trim().min(1).max(32),
		on: z.boolean().default(true)
	})
]);

export type LeafStep = z.infer<typeof leafStepSchema>;

export type BranchStep = {
	id?: string;
	if?: string;
	action: 'branch';
	cases: { if: string; steps: AutomationStep[] }[];
	else?: AutomationStep[];
};

export type AutomationStep = LeafStep | BranchStep;

export const stepSchema: z.ZodType<AutomationStep> = z.lazy(() =>
	z.union([
		leafStepSchema,
		z.object({
			...stepBase,
			action: z.literal('branch'),
			cases: z
				.array(
					z.object({
						if: celExpr,
						steps: z.array(stepSchema).min(1).max(MAX_STEPS_PER_RUN)
					})
				)
				.min(1)
				.max(10),
			else: z.array(stepSchema).min(1).max(MAX_STEPS_PER_RUN).optional()
		})
	])
);

export const automationConfigSchema = z
	.object({
		name: z.string().trim().min(1, 'Give the automation a name').max(120),
		description: z.string().trim().max(400).optional(),
		on: z.union([triggerSchema, z.array(triggerSchema).min(1).max(5)]),
		when: whenSchema,
		limits: limitsSchema,
		steps: z.array(stepSchema).min(1, 'Add at least one step').max(MAX_STEPS_PER_RUN)
	})
	.superRefine((cfg, ctx) => {
		const triggers = Array.isArray(cfg.on) ? cfg.on : [cfg.on];
		for (const t of triggers) {
			if (t.kind === 'message.received' && t.maxWait) {
				const message = !t.settle
					? 'maxWait needs settle'
					: durationMs(t.maxWait) < durationMs(t.settle)
						? 'maxWait cannot be shorter than settle'
						: undefined;
				if (message) ctx.addIssue({ code: 'custom', path: ['on', 'maxWait'], message });
			}
			if (t.kind === 'contact.quiet' && !t.byTier && !t.useTierDefault && !t.days) {
				ctx.addIssue({
					code: 'custom',
					path: ['on'],
					message: 'contact.quiet needs either days or byTier'
				});
			}
		}
		checkStepTree(cfg.steps, 0, ['steps'], ctx);
	});

function checkStepTree(
	steps: AutomationStep[],
	depth: number,
	path: (string | number)[],
	ctx: z.RefinementCtx
) {
	if (depth > MAX_BRANCH_DEPTH) {
		ctx.addIssue({
			code: 'custom',
			path,
			message: `Branch nesting exceeds maximum depth of ${MAX_BRANCH_DEPTH}`
		});
		return;
	}
	steps.forEach((step, idx) => {
		const at = [...path, idx];
		if (step.action === 'branch') {
			step.cases.forEach((c, cIdx) =>
				checkStepTree(c.steps, depth + 1, [...at, 'cases', cIdx, 'steps'], ctx)
			);
			if (step.else) checkStepTree(step.else, depth + 1, [...at, 'else'], ctx);
		} else if (step.action === 'conversation.flag' && step.sync && step.unread === undefined) {
			ctx.addIssue({
				code: 'custom',
				path: [...at, 'sync'],
				message: 'sync needs unread: true or false'
			});
		} else if (step.action === 'proposal.create') {
			if (step.kind === 'task' && !step.title) {
				ctx.addIssue({
					code: 'custom',
					path: [...at, 'title'],
					message: 'proposal.create with kind: task requires a title'
				});
			}
			if (step.kind === 'note' && !step.note) {
				ctx.addIssue({
					code: 'custom',
					path: [...at, 'note'],
					message: 'proposal.create with kind: note requires note text'
				});
			}
			if (step.kind === 'tier' && !step.tier) {
				ctx.addIssue({
					code: 'custom',
					path: [...at, 'tier'],
					message: 'proposal.create with kind: tier requires a tier'
				});
			}
		} else if (step.action === 'message.schedule' && !step.inMinutes && !step.at) {
			ctx.addIssue({
				code: 'custom',
				path: [...at, 'inMinutes'],
				message: 'message.schedule requires either inMinutes (>= 5) or at (ISO datetime)'
			});
		}
	});
}

export type AutomationConfig = z.infer<typeof automationConfigSchema>;

/** Normalizes single-trigger or multi-trigger `on` into an array. */
export const triggersOf = (config: AutomationConfig): AutomationTrigger[] =>
	Array.isArray(config.on) ? config.on : [config.on];

/** Returns true if a trigger runs on a cron schedule (vs an app lifecycle event). */
export const isScheduledTrigger = (trigger: AutomationTrigger): boolean =>
	trigger.kind === 'schedule.cron' ||
	trigger.kind === 'contact.quiet' ||
	trigger.kind === 'conversation.waiting' ||
	trigger.kind === 'conversation.active' ||
	trigger.kind === 'person.birthday_soon' ||
	trigger.kind === 'task.expired';

/** How long a `message.received` rule waits, or undefined where it runs at once. */
export function settleOf(
	config: AutomationConfig
): { settle: number; maxWait?: number } | undefined {
	for (const t of triggersOf(config)) {
		if (t.kind === 'message.received' && t.settle) {
			return {
				settle: durationMs(t.settle),
				...(t.maxWait && { maxWait: durationMs(t.maxWait) })
			};
		}
	}
	return undefined;
}

/** Cron pattern for a scheduled trigger, or undefined for event-driven triggers. */
export const cronOfTrigger = (trigger: AutomationTrigger): string | undefined =>
	'cron' in trigger ? trigger.cron : undefined;

/** Returns true if any step in the automation directly sends, schedules, or reacts to a message. */
export function hasOutboundSendStep(steps: AutomationStep[]): boolean {
	for (const s of steps) {
		if (
			s.action === 'message.send' ||
			s.action === 'message.schedule' ||
			s.action === 'message.react'
		) {
			return true;
		}
		if (s.action === 'branch') {
			if (s.cases.some((c) => hasOutboundSendStep(c.steps))) return true;
			if (s.else && hasOutboundSendStep(s.else)) return true;
		}
	}
	return false;
}

/** Every tier a rule names outright. A `{{template}}` is only known when it runs. */
export function tiersNamed(config: AutomationConfig): string[] {
	const out = new Set(config.when.tiers ?? []);
	for (const t of triggersOf(config)) {
		if (t.kind === 'contact.quiet') Object.keys(t.byTier ?? {}).forEach((name) => out.add(name));
	}
	const walk = (steps: AutomationStep[]) => {
		for (const s of steps) {
			if (s.action === 'branch') {
				s.cases.forEach((c) => walk(c.steps));
				if (s.else) walk(s.else);
			} else if ((s.action === 'person.update' || s.action === 'proposal.create') && s.tier) {
				if (!s.tier.includes('{{')) out.add(s.tier);
			}
		}
	};
	walk(config.steps);
	return [...out];
}

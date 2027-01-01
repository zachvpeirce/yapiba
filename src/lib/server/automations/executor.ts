/**
 * Multi-step conditional YAML automation executor.
 *
 * Evaluates triggers, structured `when` filters + CEL `when.expr`, and runs `steps` sequentially
 * (supporting `branch`, `stop`, `set`, `decision.ask`, `agent.run`, `task.create`, `task.update`,
 * `task.close`, `task.snooze`, `task.unsnooze`, `person.update`, `person.note`, `proposal.create`,
 * `draft.save`, `conversation.flag`, `message.send`, `message.schedule`, and `message.react`).
 *
 * Outbound send steps never execute in `dryRun` mode and always pass through `outbox.ts` guards.
 */
import { createHash } from 'node:crypto';
import { and, eq, gte, sql } from 'drizzle-orm';
import {
	evaluateCondition,
	evaluateValue,
	EARLIER_TIER_DAYS,
	MAX_STEPS_PER_RUN,
	renderTemplate,
	settleOf,
	triggersOf,
	type AutomationConfig,
	type AutomationStep,
	type AutomationTrigger
} from '../../automations/index.ts';
import {
	decisionScores,
	keptOutput,
	type MessageRef,
	type RunOutcome
} from '../../automations/runs.ts';
import { displayName } from '../../contact.ts';
import { nextBirthday } from '../../people.ts';
import { dayKey, isClosed, isSnoozed, morningOf, snoozeTime, unarchived } from '../../rules.ts';
import { findTier, tierRank, type TierSettings } from '../../tiers.ts';
import type { Conversation, Person, Priority, Task } from '../../types.ts';
import { assigneeExists } from '../agents.ts';
import { audit } from '../audit.ts';
import { readSoon } from '../beeper/connection.ts';
import type { BeeperSender } from '../beeper/send.ts';
import type { Db } from '../db/index.ts';
import {
	conversation as convTable,
	message as messageTable,
	type AutomationStepTrace
} from '../db/schema.ts';
import { saveDraft } from '../drafts.ts';
import { announce } from '../feed.ts';
import { syncSoon } from '../google/connection.ts';
import { runLocalAgent } from '../local-agents/runner.ts';
import { getLocalAgentBySlugOrId } from '../local-agents/store.ts';
import { notifyPriority } from '../push.ts';
import {
	chat as loadChat,
	inbox,
	lastContact as loadLastContact,
	repliedSince
} from '../messages.ts';
import {
	ensureAutomatedRecipientAllowed,
	reactTo,
	Refused,
	scheduleMessage,
	senderFor,
	sendMessage,
	syncRead
} from '../outbox.ts';
import { Declined, propose } from '../proposals.ts';
import { load as loadRecords, save as saveRecords } from '../records.ts';
import { loadTiers } from '../tiers.ts';
import { countRuleRunsToday, recordRun } from './store.ts';

const DAY_MS = 86_400_000;
/** A sweep gives up after this many failures in a row: the model is probably away. */
const MAX_FAILURES_IN_A_ROW = 3;
const PASSIVE_STEPS = new Set(['set', 'branch', 'stop', 'decision.ask', 'agent.run']);

/** Whether marking it would change what the owner sees: unread to read, or the other way. */
async function readChanges(db: Db, ownerId: string, id: string, unread: boolean) {
	const [row] = await db
		.select()
		.from(convTable)
		.where(and(eq(convTable.ownerId, ownerId), eq(convTable.id, id)));
	if (!row) return false;
	if (unread) return !row.markedUnread;
	const unseen = !row.seenAt || (!!row.lastMessageAt && row.lastMessageAt > row.seenAt);
	return row.markedUnread || (row.unreadCount > 0 && unseen);
}

export type AutomationEventPayload = {
	kind:
		| 'message.received'
		| 'message.sent'
		| 'conversation.unlinked'
		| 'person.created'
		| 'person.updated'
		| 'task.created'
		| 'task.status_changed'
		| 'task.snooze_expired';
	ownerId: string;
	personId?: string;
	conversationId?: string;
	taskId?: string;
	message?: {
		id: string;
		at: Date;
		fromMe: boolean;
		reaction: boolean;
		channel: string;
		hasAttachments: boolean;
	};
	taskStatusTo?: string;
	unlinkedHandle?: { identityId: string; channel: string; name: string };
};

export type DryRunTargetResult = {
	targetKind: 'person' | 'conversation' | 'task' | 'sweep';
	targetId?: string;
	targetLabel: string;
	reason: string;
	status: 'ok' | 'skipped' | 'error' | 'capped';
	steps: AutomationStepTrace[];
	previews: string[];
	error?: string;
};

export type ExecuteOptions = {
	dryRun?: boolean;
	/** In dry-run mode, optionally invoke real local agents on the first matched target. */
	executeAgentsInDryRun?: boolean;
	/** Optional target filter (for testing a single person/conversation). */
	onlyTargetId?: string;
	fetchImpl?: typeof fetch;
	beeperSender?: BeeperSender;
	now?: Date;
};

type EvalTarget = {
	targetKind: 'person' | 'conversation' | 'task' | 'sweep';
	targetId?: string;
	targetLabel: string;
	reason: string;
	person?: Person;
	conversation?: Conversation;
	task?: Task;
	message?: AutomationEventPayload['message'];
	extraContext?: Record<string, unknown>;
};

function personToCel(p?: Person): Record<string, unknown> {
	if (!p) return {};
	const full = displayName(p);
	return {
		id: p.id,
		name: full,
		firstName: p.name.given || full,
		tier: p.tier,
		labels: p.labels,
		channels: [...new Set(p.identities.map((i) => i.channel))],
		doNotContact: !!p.doNotContact,
		noReplies: !!p.noReplies,
		archived: !!p.archivedAt,
		// Their own interval, or 0 when the rules decide.
		keepInTouchDays: p.keepInTouchDays ?? 0
	};
}

function conversationToCel(c?: Conversation): Record<string, unknown> {
	if (!c) return {};
	return {
		id: c.id,
		channel: c.channel,
		kind: c.kind,
		title: c.title ?? '',
		unread: !!c.unread,
		unanswered: !!c.unanswered,
		automated: !!c.automated,
		soon: c.soon ?? '',
		flagged: !!c.flagged,
		noReplies: !!c.noReplies,
		lastAt: c.lastAt?.toISOString() ?? '',
		theirAt: c.theirAt?.toISOString() ?? ''
	};
}

function taskToCel(t?: Task): Record<string, unknown> {
	if (!t) return {};
	return {
		id: t.id,
		type: t.type,
		title: t.title,
		priority: t.priority,
		status: t.status,
		source: t.source ?? 'manual',
		assignee: t.assignee,
		personId: t.personId ?? '',
		conversationId: t.conversationId ?? '',
		dueOn: t.dueOn ?? '',
		ruleId: t.ruleId ?? ''
	};
}

function matchesWhen(
	config: AutomationConfig,
	target: EvalTarget,
	celContext: Record<string, unknown>
): boolean {
	const w = config.when;
	const p = target.person;
	const c = target.conversation;

	if (p) {
		if (w.excludeArchived && p.archivedAt) return false;
		if (w.excludeDoNotContact && p.doNotContact) return false;
		if (w.tiers?.length && !w.tiers.includes(p.tier)) return false;
		if (w.includeLabels?.length && !w.includeLabels.some((l) => p.labels.includes(l))) return false;
		if (w.excludeLabels?.length && w.excludeLabels.some((l) => p.labels.includes(l))) return false;
	} else if (w.tiers?.length || w.includeLabels?.length) {
		return false;
	}

	if (w.channels?.length) {
		const convChannel = c?.channel ?? target.message?.channel;
		const personMatches = p?.identities.some((i) => w.channels!.includes(i.channel));
		const convMatches = convChannel ? w.channels.includes(convChannel) : false;
		if (!convMatches && !personMatches) return false;
	}

	if (c) {
		if (w.conversationKind !== 'any' && c.kind !== w.conversationKind) return false;
		if (w.excludeAutomated && c.automated) return false;
		if (w.unansweredOnly && !c.unanswered) return false;
	} else if (w.conversationKind !== 'any' || w.unansweredOnly) {
		return false;
	}

	if (w.expr) {
		try {
			if (!evaluateCondition(w.expr, celContext)) return false;
		} catch {
			return false;
		}
	}

	return true;
}

function computeDedupeKey(
	ruleId: string,
	config: AutomationConfig,
	stepKey: string | undefined,
	target: EvalTarget,
	celContext: Record<string, unknown>,
	now: Date
): string | undefined {
	if (stepKey) return `${ruleId}:${renderTemplate(stepKey, celContext)}`;
	if (config.limits?.dedupeKey) {
		return `${ruleId}:${renderTemplate(config.limits.dedupeKey, celContext)}`;
	}
	const mode = config.limits?.dedupe;
	if (!mode || mode === 'none') return undefined;
	const today = dayKey(now);
	switch (mode) {
		case 'per-person-per-day':
			return target.person ? `${ruleId}:p:${target.person.id}:${today}` : undefined;
		case 'per-person-per-month': {
			// A birthday counts in its own month: the days leading up to it may start in the one before.
			const ahead = target.extraContext?.birthdayInDays;
			const month = dayKey(now, typeof ahead === 'number' ? ahead : 0).slice(0, 7);
			return target.person ? `${ruleId}:p:${target.person.id}:${month}` : undefined;
		}
		case 'per-conversation':
			return target.conversation ? `${ruleId}:c:${target.conversation.id}` : undefined;
		case 'per-conversation-message':
			return target.message
				? `${ruleId}:m:${target.conversation?.id ?? ''}:${target.message.id}`
				: target.conversation
					? `${ruleId}:c:${target.conversation.id}:${target.conversation.lastAt?.toISOString() ?? today}`
					: undefined;
		case 'per-last-sent':
			return target.conversation
				? `${ruleId}:ls:${target.conversation.id}:${target.conversation.lastAt?.toISOString().slice(0, 10) ?? today}`
				: undefined;
	}
}

const taskOutcome = (what: RunOutcome['what'], task: Task): RunOutcome => ({
	kind: task.type === 'proposal' ? 'proposal' : 'task',
	what,
	taskId: task.id,
	label: task.title.slice(0, 200)
});

const personOutcome = (what: RunOutcome['what'], person: Person): RunOutcome => ({
	kind: 'person',
	what,
	personId: person.id,
	label: displayName(person)
});

type CreateStep = Extract<AutomationStep, { action: 'task.create' }>;

/** Whether an open task of this kind is already about the same chat or person. */
function openAlready(step: CreateStep, target: EvalTarget, tasks: Task[]): Task | undefined {
	return tasks.find(
		(t) =>
			!isClosed(t) &&
			!t.archivedAt &&
			t.type === step.taskType &&
			((target.conversation && t.conversationId === target.conversation.id) ||
				(target.person && t.personId === target.person.id))
	);
}

/**
 * True when all a rule would do for this target is add tasks it already added. Asked before
 * any step runs, so a duplicate neither calls a model nor uses up the daily limit. A key built
 * from a step's result is only known later.
 */
function nothingNew(
	ruleId: string,
	config: AutomationConfig,
	target: EvalTarget,
	celContext: Record<string, unknown>,
	tasks: Task[],
	now: Date
): boolean {
	const creates: CreateStep[] = [];
	let other = false;
	const walk = (steps: AutomationStep[]) => {
		for (const s of steps) {
			if (s.action === 'branch') {
				s.cases.forEach((c) => walk(c.steps));
				if (s.else) walk(s.else);
			} else if (s.action === 'task.create') creates.push(s);
			else if (!PASSIVE_STEPS.has(s.action)) other = true;
		}
	};
	walk(config.steps);
	if (other || !creates.length) return false;
	return creates.every((step) => {
		if (step.unlessOpen && openAlready(step, target, tasks)) return true;
		const template = step.dedupeKey ?? config.limits?.dedupeKey;
		if (template?.includes('steps.')) return false;
		const key = computeDedupeKey(ruleId, config, step.dedupeKey, target, celContext, now);
		return !!key && tasks.some((t) => t.dedupeKey === key && !t.archivedAt);
	});
}

const deterministicTaskId = (dedupeKey: string) =>
	`rule-${createHash('sha256').update(dedupeKey).digest('hex').slice(0, 24)}`;

const deterministicActionId = (prefix: string, dedupeKey: string) =>
	`${prefix}-${createHash('sha256').update(dedupeKey).digest('hex').slice(0, 24)}`;

const isDev = () => process.env.NODE_ENV !== 'production';

async function resolveTargetConversation(
	db: Db,
	ownerId: string,
	target: EvalTarget,
	explicitConversationId?: string
): Promise<{ id: string; channel: string } | null> {
	if (explicitConversationId) {
		const [row] = await db
			.select({ id: convTable.id, channel: convTable.channel })
			.from(convTable)
			.where(and(eq(convTable.ownerId, ownerId), eq(convTable.id, explicitConversationId)));
		return row ?? null;
	}
	if (target.conversation) {
		return { id: target.conversation.id, channel: target.conversation.channel };
	}
	if (target.person) {
		// Never pick a group automatically: look up the person's direct chats only.
		const page = await loadChat(db, ownerId, { person: target.person.id, limit: 1 });
		const directs = page.conversations.filter((c) => c.kind === 'direct');
		if (!directs.length) return null;
		const preferredChannel = target.person.identities.find((i) => i.preferred)?.channel;
		const chosen =
			(preferredChannel ? directs.find((c) => c.channel === preferredChannel) : undefined) ??
			directs[0];
		return { id: chosen.id, channel: chosen.channel };
	}
	return null;
}

/** Made-up answers in the shape the agent is set to give, so later steps can be tried. */
async function simulatedOutput(
	db: Db,
	ownerId: string,
	step: Extract<AutomationStep, { action: 'decision.ask' | 'agent.run' }>
): Promise<Record<string, unknown>> {
	const agent = await getLocalAgentBySlugOrId(db, ownerId, step.agent);
	if (step.action === 'decision.ask') {
		const questions = step.questions ?? agent?.decisionQuestions ?? {};
		const answers = Object.entries(questions).map(([key, q]) => {
			if (q.type === 'noul') return [key, 0.8];
			const options = Object.keys(q.criteria);
			return [key, Object.fromEntries(options.map((o) => [o, 1 / options.length]))];
		});
		return {
			needs_reply: 0.8,
			open_ask: 0.5,
			how_soon: { now: 0.2, day: 0.6, week: 0.2 },
			...Object.fromEntries(answers),
			simulated: true
		};
	}
	const preview = `[Dry-run preview: ${step.agent} would run here]`;
	const fields = (agent?.outputSchema ?? []).map((f) => [
		f.name,
		f.type === 'boolean'
			? true
			: f.type === 'number'
				? 1
				: f.type === 'enum'
					? (f.values?.[0] ?? preview)
					: preview
	]);
	return {
		text: preview,
		why: 'Simulated dry-run output',
		...Object.fromEntries(fields),
		simulated: true
	};
}

/** Runs all steps of a rule against one matched target. */
async function runStepsForTarget(
	db: Db,
	ownerId: string,
	ruleId: string,
	config: AutomationConfig,
	triggerKind: string,
	target: EvalTarget,
	records: { people: Person[]; tasks: Task[]; versions: Record<string, number> },
	tiers: TierSettings,
	opts: {
		dryRun: boolean;
		allowLiveAgents: boolean;
		fetchImpl?: typeof fetch;
		beeperSender?: BeeperSender;
		now: Date;
	}
): Promise<DryRunTargetResult> {
	const startedAt = new Date();
	// Known before the run is recorded, so what it makes can point to it.
	const runId = crypto.randomUUID();
	const origin = { ruleName: config.name, runId, at: opts.now };
	/** What each agent step said it relied on, by step id. Empty when it did not say. */
	const named = new Map<string, MessageRef[]>();

	/** The message that set the rule off, when it is one that is stored. */
	const setOff = async (): Promise<MessageRef[]> => {
		if (!target.message || !target.conversation) return [];
		const [stored] = await db
			.select({ id: messageTable.id })
			.from(messageTable)
			.where(
				and(
					eq(messageTable.ownerId, ownerId),
					eq(messageTable.conversationId, target.conversation.id),
					eq(messageTable.id, target.message.id)
				)
			);
		// A message just sent, or a stand-in for trying a rule, has no row under this id.
		return stored ? [{ conversationId: target.conversation.id, id: stored.id }] : [];
	};

	/**
	 * Where an item came from. One worded by an agent has only the lines that agent named, if any;
	 * one worded by the rule has the message that set it off.
	 */
	const sourceOf = async (...templates: (string | null | undefined)[]) => {
		const used = templates.flatMap((t) =>
			[...(t ?? '').matchAll(/\bsteps\.(\w+)/g)].map((m) => m[1]).filter((id) => named.has(id))
		);
		const refs = used.length ? used.flatMap((id) => named.get(id)!) : await setOff();
		const conversationId = target.conversation?.id ?? refs[0]?.conversationId;
		const ids = [
			...new Set(refs.filter((r) => r.conversationId === conversationId).map((r) => r.id))
		].slice(0, 5);
		return {
			conversationId,
			origin: {
				...origin,
				...(ids.length && { messageIds: ids }),
				// The chat is only where the source is: the item is still about the person.
				...(ids.length && target.person && !target.conversation && { aboutPerson: true })
			}
		};
	};
	/** By place in the trace: the condition a step ran, or was skipped, on. */
	const conditions = new Map<number, string>();
	let current: { index: number; step: AutomationStep } | undefined;
	const traced = () => trace.map((t) => ({ ...t, condition: conditions.get(t.index) }));
	const stepsState: Record<string, unknown> = {};
	const trace: AutomationStepTrace[] = [];
	const previews: string[] = [];
	let executedCount = 0;
	let stopped = false;
	let wrote = false;

	/** A rule that waited must not answer, or draft an answer, once you have. */
	const answered = async () =>
		triggerKind === 'message.received' &&
		!!target.conversation &&
		!!target.message &&
		(await repliedSince(db, ownerId, target.conversation.id, target.message.at));
	const waited = !!settleOf(config);

	const today = dayKey(opts.now);
	const makeContext = (): Record<string, unknown> => ({
		event: { kind: triggerKind },
		person: personToCel(target.person),
		conversation: conversationToCel(target.conversation),
		task: taskToCel(target.task),
		message: target.message
			? {
					id: target.message.id,
					fromMe: target.message.fromMe,
					reaction: target.message.reaction,
					channel: target.message.channel,
					hasAttachments: target.message.hasAttachments,
					at: target.message.at.toISOString()
				}
			: {},
		context: target.extraContext ?? {},
		steps: stepsState,
		today: { date: today, month: today.slice(0, 7) }
	});

	async function execList(steps: AutomationStep[]): Promise<void> {
		for (const step of steps) {
			if (stopped) return;
			if (executedCount >= MAX_STEPS_PER_RUN) {
				throw new Error(`Exceeded maximum of ${MAX_STEPS_PER_RUN} executed steps.`);
			}
			const stepIndex = trace.length;
			const stepStart = performance.now();
			const ctx = makeContext();
			current = { index: stepIndex, step };

			if (step.if) {
				conditions.set(stepIndex, step.if);
				let cond = false;
				try {
					cond = evaluateCondition(step.if, ctx);
				} catch (err) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: step.action,
						status: 'error',
						durationMs: Math.round(performance.now() - stepStart),
						error: err instanceof Error ? err.message : 'Condition error'
					});
					throw err;
				}
				if (!cond) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: step.action,
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'Condition false'
					});
					continue;
				}
			}

			executedCount++;

			if (step.action === 'stop') {
				stopped = true;
				const reason = step.reason ? renderTemplate(step.reason, ctx) : 'Stopped by rule';
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'stop',
					status: 'stopped',
					durationMs: Math.round(performance.now() - stepStart),
					summary: reason
				});
				previews.push(`Stop: ${reason}`);
				return;
			}

			if (step.action === 'set') {
				const computed: Record<string, unknown> = {};
				for (const [k, raw] of Object.entries(step.values)) {
					if (typeof raw === 'string') {
						if (raw.includes('{{')) computed[k] = renderTemplate(raw, ctx);
						else {
							try {
								computed[k] = evaluateValue(raw, ctx);
							} catch {
								computed[k] = raw;
							}
						}
					} else {
						computed[k] = raw;
					}
				}
				stepsState[step.id] = computed;
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'set',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary: `Set ${Object.keys(computed).join(', ')}`
				});
				continue;
			}

			if (step.action === 'branch') {
				let matchedIdx = -1;
				for (let i = 0; i < step.cases.length; i++) {
					if (evaluateCondition(step.cases[i].if, ctx)) {
						matchedIdx = i;
						break;
					}
				}
				if (matchedIdx >= 0) conditions.set(stepIndex, step.cases[matchedIdx].if);
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'branch',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary:
						matchedIdx >= 0
							? `Matched case #${matchedIdx + 1}`
							: step.else
								? 'Matched else'
								: 'No branch matched'
				});
				if (matchedIdx >= 0) await execList(step.cases[matchedIdx].steps);
				else if (step.else) await execList(step.else);
				continue;
			}

			if (step.action === 'decision.ask' || step.action === 'agent.run') {
				if (opts.dryRun && !opts.allowLiveAgents) {
					const simulated = await simulatedOutput(db, ownerId, step);
					if (step.id) stepsState[step.id] = simulated;
					const msg =
						step.action === 'decision.ask'
							? `Decision agent "${step.agent}" (simulated in dry-run)`
							: `Local agent "${step.agent}" (simulated in dry-run)`;
					trace.push({
						index: stepIndex,
						id: step.id,
						action: step.action,
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: msg
					});
					previews.push(msg);
					continue;
				}

				const res = await runLocalAgent(
					db,
					ownerId,
					step.agent,
					{
						personId: target.person?.id,
						conversationId: target.conversation?.id,
						taskId: target.task?.id,
						steps: stepsState,
						...(step.action === 'agent.run' && {
							input: step.input,
							promptOverride: step.promptOverride
								? renderTemplate(step.promptOverride, ctx)
								: undefined
						}),
						...(step.action === 'decision.ask' && {
							decisionPreset: step.preset,
							decisionQuestions: step.questions
						})
					},
					{ fetchImpl: opts.fetchImpl, now: opts.now }
				);
				if (step.id) {
					stepsState[step.id] = res.output;
					if (step.action === 'agent.run') named.set(step.id, res.source ?? []);
				}
				const summary =
					step.action === 'decision.ask'
						? `${res.agentName}: ${Object.entries(res.output)
								.map(([k, v]) => `${k}=${typeof v === 'number' ? v : JSON.stringify(v)}`)
								.join(', ')}`
						: `${res.agentName} (${res.model}, ${res.durationMs}ms)`;
				trace.push({
					index: stepIndex,
					id: step.id,
					action: step.action,
					status: 'ok',
					durationMs: res.durationMs,
					summary: summary.slice(0, 220),
					agent: { name: res.agentName, model: res.model },
					...(step.action === 'decision.ask'
						? { scores: decisionScores(config, step.id, res.output) }
						: { output: keptOutput(res.output) }),
					...(res.read && {
						read: {
							from: res.read[0].at.toISOString(),
							to: res.read.at(-1)!.at.toISOString(),
							messages: res.read.map(({ conversationId, id }) => ({ conversationId, id }))
						}
					})
				});
				previews.push(summary.slice(0, 220));
				continue;
			}

			if (step.action === 'task.create') {
				// A model may answer at any length, so these are cut to what a task holds.
				const title = renderTemplate(step.title, ctx).trim().slice(0, 200);
				const reason = renderTemplate(step.reason, ctx).trim().slice(0, 2000);
				const opener = step.opener
					? renderTemplate(step.opener, ctx).trim().slice(0, 5000) || undefined
					: undefined;
				const dueOn = step.dueOn ? renderTemplate(step.dueOn, ctx).trim() : undefined;
				const dedupeKey = computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now);
				const preview = `Task (${step.priority as Priority} · ${step.taskType}): “${title}”`;
				const already = step.unlessOpen && openAlready(step, target, records.tasks);
				if (!opts.dryRun && !(await assigneeExists(db, ownerId, step.assignee))) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'task.create',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No agent is called that'
					});
					continue;
				}
				if (!title || already) {
					trace.push({
						...(already && {
							outcomes: [taskOutcome('already-open', already)]
						}),
						index: stepIndex,
						id: step.id,
						action: 'task.create',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: already ? 'One is already open' : 'No title to give it'
					});
					continue;
				}
				previews.push(preview);

				if (opts.dryRun) {
					if (step.id) stepsState[step.id] = { title, dedupeKey, dryRun: true };
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'task.create',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview
					});
					continue;
				}

				// Duplicate check by dedupeKey across existing tasks.
				const same =
					dedupeKey && records.tasks.find((t) => t.dedupeKey === dedupeKey && !t.archivedAt);
				if (same) {
					trace.push({
						outcomes: [taskOutcome('duplicate', same)],
						index: stepIndex,
						id: step.id,
						action: 'task.create',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'Duplicate skipped'
					});
					continue;
				}

				const from = await sourceOf(step.title, step.reason, step.opener);
				const id = dedupeKey ? deterministicTaskId(dedupeKey) : `rule-${crypto.randomUUID()}`;
				const record: Task = {
					id,
					type: step.taskType,
					personId: target.person?.id,
					conversationId: from.conversationId,
					title,
					reason,
					source: 'rule',
					ruleId,
					origin: from.origin,
					dedupeKey,
					assignee: step.assignee,
					priority: step.priority,
					since: opts.now,
					dueOn: dueOn && /^\d{4}-\d{2}-\d{2}$/.test(dueOn) ? dueOn : undefined,
					opener,
					status: 'todo'
				};
				const [saved] = await saveRecords(db, ownerId, [{ kind: 'task', version: 0, record }], {
					fromAutomation: true
				});
				if (saved.ok) {
					records.tasks.push(record);
					records.versions[`task:${id}`] = saved.version;
					announce();
				}
				if (step.id) stepsState[step.id] = { id, added: saved.ok };
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'task.create',
					status: saved.ok ? 'ok' : 'skipped',
					durationMs: Math.round(performance.now() - stepStart),
					summary: saved.ok ? preview : 'Already exists',
					outcomes: [taskOutcome(saved.ok ? 'created' : 'duplicate', record)]
				});
				continue;
			}

			if (step.action === 'task.close') {
				const matching = unarchived(records.tasks, records.people).filter((t) => {
					if (isClosed(t)) return false;
					if (target.task && t.id !== target.task.id) return false;
					if (!target.task && target.person && t.personId !== target.person.id) return false;
					if (
						!target.task &&
						!target.person &&
						target.conversation &&
						t.conversationId !== target.conversation.id
					)
						return false;
					// A proposal waits for your own answer unless the rule asks for proposals.
					if (!target.task && !target.person && t.type === 'proposal') {
						if (!step.types?.includes(t.type)) return false;
					}
					if (step.types?.length && !step.types.includes(t.type)) return false;
					if (step.sources?.length && !step.sources.includes(t.source ?? 'manual')) return false;
					return true;
				});
				const summary = `Close ${matching.length} task(s) as ${step.status}`;
				previews.push(summary);
				let closed: Task[] = [];
				if (!opts.dryRun && matching.length) {
					const reason = step.reason ? renderTemplate(step.reason, ctx).trim() : '';
					const changes = matching.map((t) => ({
						kind: 'task' as const,
						version: records.versions[`task:${t.id}`] ?? 1,
						record: {
							...t,
							status: step.status,
							snoozedUntil: undefined,
							wakeOnReply: undefined,
							statusChangedAt: opts.now,
							...(reason && { reason: t.reason ? `${t.reason} (${reason})` : reason })
						}
					}));
					const results = await saveRecords(db, ownerId, changes, { fromAutomation: true });
					for (const r of results) {
						if (r.ok) records.versions[`task:${r.id}`] = r.version;
					}
					closed = matching.filter((t) => results.some((r) => r.ok && r.id === t.id));
					if (results.some((r) => r.ok)) announce();
				}
				if (step.id) stepsState[step.id] = { closed: matching.length };
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'task.close',
					status: matching.length ? 'ok' : 'skipped',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					outcomes: closed.map((t) => taskOutcome('closed', t))
				});
				continue;
			}

			if (step.action === 'task.snooze' || step.action === 'task.unsnooze') {
				const t = target.task;
				if (!t || isClosed(t)) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: step.action,
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No open task in target'
					});
					continue;
				}
				let until: Date | undefined;
				if (step.action === 'task.snooze') {
					const day = step.until ? renderTemplate(step.until, ctx).trim() : '';
					until = day
						? morningOf(day)
						: step.days
							? morningOf(dayKey(opts.now, step.days))
							: snoozeTime(step.choice ?? 'next-week', opts.now);
					if (!until || Number.isNaN(until.getTime())) {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: step.action,
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: `Not a date: “${day}”`
						});
						continue;
					}
				}
				const untilReply = step.action === 'task.snooze' && step.untilReply;
				const summary = until
					? `Snooze task until ${untilReply ? 'they reply, or ' : ''}${dayKey(until)}`
					: 'Wake snoozed task';
				previews.push(summary);
				let snoozed = false;
				if (!opts.dryRun) {
					const updated: Task = {
						...t,
						snoozedUntil: until,
						wakeOnReply: untilReply || undefined,
						statusChangedAt: opts.now
					};
					const [r] = await saveRecords(
						db,
						ownerId,
						[{ kind: 'task', version: records.versions[`task:${t.id}`] ?? 1, record: updated }],
						{ fromAutomation: true }
					);
					if (r.ok) {
						snoozed = true;
						records.versions[`task:${t.id}`] = r.version;
						announce();
					}
				}
				trace.push({
					index: stepIndex,
					id: step.id,
					action: step.action,
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					...(snoozed && { outcomes: [taskOutcome(until ? 'snoozed' : 'woken', t)] })
				});
				continue;
			}

			if (step.action === 'proposal.create') {
				try {
					const reason =
						renderTemplate(step.reason, ctx).trim() || `Proposed by rule “${config.name}”`;
					const dedupeKey = computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now);
					const by = `Rule: ${config.name}`;
					let preview = '';
					const from = await sourceOf(step.title, step.reason, step.opener, step.note, step.tier);
					const madeBy = { ruleId, origin: from.origin };
					let outcomes: RunOutcome[] = [];
					const proposed = (res: { id: string; added: boolean }, label: string) => {
						if (step.id) stepsState[step.id] = res;
						if (res.added) announce();
						outcomes = [
							{
								kind: 'proposal',
								what: res.added ? 'created' : 'duplicate',
								taskId: res.id,
								label: label.slice(0, 200)
							}
						];
					};

					if (step.kind === 'task') {
						const title = renderTemplate(step.title!, ctx).trim();
						const opener = step.opener ? renderTemplate(step.opener, ctx).trim() : undefined;
						preview = `Propose task (${step.priority}): “${title}”`;
						previews.push(preview);
						if (!opts.dryRun) {
							{
								const res = await propose(db, ownerId, {
									kind: 'task',
									by,

									madeBy,
									key: dedupeKey,
									reason,
									conversationId: from.conversationId,
									title,
									personId: target.person?.id,
									priority: step.priority,
									opener
								});
								proposed(res, title);
							}
						}
					} else if (step.kind === 'note' && target.person) {
						const note = renderTemplate(step.note!, ctx).trim();
						preview = `Propose note for ${displayName(target.person)}`;
						previews.push(preview);
						if (!opts.dryRun) {
							const res = await propose(db, ownerId, {
								kind: 'note',
								by,

								madeBy,
								key: dedupeKey,
								reason,
								conversationId: from.conversationId,
								personId: target.person.id,
								note
							});
							proposed(res, displayName(target.person));
						}
					} else if (step.kind === 'tier' && target.person && step.tier) {
						const tier = renderTemplate(step.tier, ctx).trim();
						// An agent's answer may be anything, so only one of your tiers is ever proposed.
						const known = findTier(tiers, tier);
						if (!known || tier === target.person.tier) {
							const summary = known ? `Already ${tier}` : 'No tier to propose';
							trace.push({
								index: stepIndex,
								id: step.id,
								action: 'proposal.create',
								status: 'skipped',
								durationMs: Math.round(performance.now() - stepStart),
								summary
							});
							continue;
						}
						preview = `Propose tier ${tier} for ${displayName(target.person)}`;
						previews.push(preview);
						if (!opts.dryRun) {
							const res = await propose(db, ownerId, {
								kind: 'tier',
								by,

								madeBy,
								key: dedupeKey,
								reason,
								conversationId: from.conversationId,
								personId: target.person.id,
								tier
							});
							proposed(res, displayName(target.person));
						}
					} else {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: 'proposal.create',
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: 'No contact target for proposal'
						});
						continue;
					}

					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'proposal.create',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview,
						outcomes
					});
					continue;
				} catch (err) {
					if (!(err instanceof Declined)) throw err;
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'proposal.create',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: err.message
					});
					continue;
				}
			}

			if (step.action === 'draft.save') {
				if (!target.conversation) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'draft.save',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No conversation in target'
					});
					continue;
				}
				const text = renderTemplate(step.text, ctx).trim();
				const why = renderTemplate(step.why, ctx).trim() || `Suggested by rule “${config.name}”`;
				const from = await sourceOf(step.text, step.why);
				const dedupeKey = computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now);
				const preview = `Save suggested draft on ${target.conversation.channel} (${text.length} chars)`;
				previews.push(preview);
				let held: string | undefined;
				let saved = false;
				if (!opts.dryRun && text && (await answered())) held = 'You have replied';
				else if (!opts.dryRun && text) {
					const res = await saveDraft(db, ownerId, {
						conversationId: target.conversation.id,
						personId: target.person?.id,
						text,
						why,
						by: config.name,
						ruleId,
						origin: from.origin,
						dedupeKey,
						basedOnMessageAt: target.message?.at ?? target.conversation.theirAt
					});
					if (step.id) stepsState[step.id] = res;
					held = res.why;
					saved = res.added;
				}
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'draft.save',
					status: text && !held ? 'ok' : 'skipped',
					durationMs: Math.round(performance.now() - stepStart),
					summary: held ?? preview,
					...(saved && {
						outcomes: [{ kind: 'draft', what: 'saved', conversationId: target.conversation.id }]
					})
				});
				continue;
			}

			if (step.action === 'task.update') {
				const candidates = target.task
					? [target.task]
					: unarchived(records.tasks, records.people).filter(
							(t) =>
								!isClosed(t) &&
								((target.person && t.personId === target.person.id) ||
									(!target.person &&
										t.type !== 'proposal' &&
										target.conversation &&
										t.conversationId === target.conversation.id))
						);
				if (!candidates.length) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'task.update',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No matching task in target'
					});
					continue;
				}
				const renderedTitle = step.title ? renderTemplate(step.title, ctx).trim() : undefined;
				const renderedReason = step.reason ? renderTemplate(step.reason, ctx).trim() : undefined;
				const renderedOpener =
					step.opener === null
						? null
						: step.opener
							? renderTemplate(step.opener, ctx).trim()
							: undefined;
				const renderedDue =
					step.dueOn === null
						? null
						: step.dueOn
							? renderTemplate(step.dueOn, ctx).trim()
							: undefined;
				if (step.assignee && !opts.dryRun && !(await assigneeExists(db, ownerId, step.assignee))) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'task.update',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No agent is called that'
					});
					continue;
				}
				const summary = `Update ${candidates.length} task(s)`;
				previews.push(summary);

				if (!opts.dryRun) {
					const changes = candidates.map((t) => {
						const nextStatus = step.status ?? t.status;
						const closing = nextStatus === 'done' || nextStatus === 'wont-do';
						const updated: Task = {
							...t,
							...(renderedTitle && { title: renderedTitle }),
							...(renderedReason !== undefined && { reason: renderedReason }),
							...(step.priority && { priority: step.priority }),
							status: nextStatus,
							...(step.assignee && { assignee: step.assignee }),
							dueOn:
								renderedDue === null
									? undefined
									: renderedDue && /^\d{4}-\d{2}-\d{2}$/.test(renderedDue)
										? renderedDue
										: t.dueOn,
							opener:
								renderedOpener === null
									? undefined
									: renderedOpener !== undefined
										? renderedOpener
										: t.opener,
							...(closing && { snoozedUntil: undefined, wakeOnReply: undefined }),
							...(step.status && { statusChangedAt: opts.now }),
							archivedAt:
								step.archived === true
									? (t.archivedAt ?? opts.now)
									: step.archived === false
										? undefined
										: t.archivedAt
						};
						return {
							kind: 'task' as const,
							version: records.versions[`task:${t.id}`] ?? 1,
							record: updated
						};
					});
					const results = await saveRecords(db, ownerId, changes, { fromAutomation: true });
					for (let i = 0; i < results.length; i++) {
						const r = results[i];
						if (r.ok) {
							records.versions[`task:${r.id}`] = r.version;
							const idx = records.tasks.findIndex((x) => x.id === r.id);
							if (idx >= 0) records.tasks[idx] = changes[i].record;
							if (target.task?.id === r.id) target.task = changes[i].record;
						}
					}
					if (results.some((r) => r.ok)) announce();
				}
				if (step.id) stepsState[step.id] = { updated: candidates.length };
				const changed = candidates.filter((t) => records.tasks.find((x) => x.id === t.id) !== t);
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'task.update',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					outcomes: changed.map((t) => taskOutcome('changed', t))
				});
				continue;
			}

			if (step.action === 'person.update') {
				const p = target.person;
				if (!p) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'person.update',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No contact in target'
					});
					continue;
				}
				let labels = [...p.labels];
				if (step.addLabels?.length) labels.push(...step.addLabels);
				if (step.removeLabels?.length) {
					const drop = new Set(step.removeLabels);
					labels = labels.filter((l) => !drop.has(l));
				}
				labels = [...new Set(labels)];
				const renderedAbout =
					step.about !== undefined ? renderTemplate(step.about, ctx).trim() : undefined;
				const updated: Person = {
					...p,
					...(renderedAbout !== undefined && { about: renderedAbout }),
					labels,
					keepInTouchDays:
						step.keepInTouchDays === null
							? undefined
							: step.keepInTouchDays !== undefined
								? step.keepInTouchDays
								: p.keepInTouchDays,
					...(step.doNotContact !== undefined && { doNotContact: step.doNotContact }),
					...(step.noReplies !== undefined && { noReplies: step.noReplies }),
					archivedAt:
						step.archived === true
							? (p.archivedAt ?? opts.now)
							: step.archived === false
								? undefined
								: p.archivedAt
				};
				const summary = `Update contact ${displayName(p)}`;
				if (step.tier !== undefined) {
					const tier = renderTemplate(step.tier, ctx).trim();
					if (!findTier(tiers, tier)) throw new Error(`There is no tier called “${tier}”.`);
					updated.tier = tier;
				}
				previews.push(summary);
				let changed = false;
				if (!opts.dryRun) {
					const [r] = await saveRecords(
						db,
						ownerId,
						[{ kind: 'person', version: records.versions[`person:${p.id}`] ?? 1, record: updated }],
						{ fromAutomation: true }
					);
					if (r.ok) {
						changed = true;
						records.versions[`person:${p.id}`] = r.version;
						const idx = records.people.findIndex((x) => x.id === p.id);
						if (idx >= 0) records.people[idx] = updated;
						target.person = updated;
						syncSoon(db, isDev(), ownerId);
						announce();
					}
				}
				if (step.id) stepsState[step.id] = { personId: p.id, updated: true };
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'person.update',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					...(changed && { outcomes: [personOutcome('changed', p)] })
				});
				continue;
			}

			if (step.action === 'person.note') {
				const p = target.person;
				if (!p) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'person.note',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No contact in target'
					});
					continue;
				}
				const text = renderTemplate(step.text, ctx).trim();
				if (!text) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'person.note',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'Empty note text'
					});
					continue;
				}
				const dedupeBase =
					computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now) ??
					`${ruleId}:note:${p.id}:${target.message?.id ?? today}`;
				const noteId = deterministicActionId('note', dedupeBase);
				const summary = `Add note to ${displayName(p)}`;
				previews.push(summary);
				let noted = false;
				if (!opts.dryRun) {
					if (p.notes.some((n) => n.id === noteId)) {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: 'person.note',
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: 'Duplicate note skipped'
						});
						continue;
					}
					const updated: Person = {
						...p,
						notes: [...p.notes, { id: noteId, text, at: opts.now, by: `Rule: ${config.name}` }]
					};
					const [r] = await saveRecords(
						db,
						ownerId,
						[{ kind: 'person', version: records.versions[`person:${p.id}`] ?? 1, record: updated }],
						{ fromAutomation: true }
					);
					if (r.ok) {
						records.versions[`person:${p.id}`] = r.version;
						const idx = records.people.findIndex((x) => x.id === p.id);
						if (idx >= 0) records.people[idx] = updated;
						target.person = updated;
						noted = true;
						announce();
					}
				}
				if (step.id) stepsState[step.id] = { noteId };
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'person.note',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					...(noted && { outcomes: [personOutcome('noted', p)] })
				});
				continue;
			}

			if (step.action === 'conversation.flag') {
				if (!target.conversation) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'conversation.flag',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No conversation in target'
					});
					continue;
				}
				const parts = [
					step.soon && `soon=${step.soon}`,
					step.needsReply !== undefined && `needsReply=${step.needsReply}`,
					step.unread !== undefined && `unread=${step.unread}`,
					step.priority !== undefined && `priority=${step.priority}`,
					step.sync && 'sync'
				].filter(Boolean);
				const summary = `Flag conversation (${parts.join(', ') || 'no-op'})`;
				previews.push(summary);
				if (!opts.dryRun && parts.length) {
					const anchor = target.conversation.lastAt ?? opts.now;
					const set: Partial<typeof convTable.$inferInsert> = { updatedAt: opts.now };
					if (step.soon || step.needsReply === true || step.priority === true) {
						set.ruleMark = { ...origin, ruleId, messageAt: anchor };
					} else if (step.needsReply === false || step.priority === false) set.ruleMark = null;
					if (step.soon) set.soon = step.soon;
					if (step.needsReply === true) {
						set.needsReplyAt = opts.now;
						set.noReplyAt = null;
					} else if (step.needsReply === false) {
						set.noReplyAt = anchor;
						set.needsReplyAt = null;
					}
					// Newly priority only when this message was not already marked, so it alerts once.
					let newlyPriority = false;
					if (step.priority === true) {
						const [was] = await db
							.select({ priorityAt: convTable.priorityAt })
							.from(convTable)
							.where(and(eq(convTable.ownerId, ownerId), eq(convTable.id, target.conversation.id)));
						newlyPriority = !was?.priorityAt || was.priorityAt < anchor;
						set.priorityAt = anchor;
					} else if (step.priority === false) set.priorityAt = null;
					// Asked before the mark below, so the source hears only of a change.
					const changes =
						step.sync && step.unread !== undefined
							? await readChanges(db, ownerId, target.conversation.id, step.unread)
							: false;
					if (step.unread === true) set.markedUnread = true;
					else if (step.unread === false) {
						set.markedUnread = false;
						set.seenAt = anchor;
					}
					await db
						.update(convTable)
						.set(set)
						.where(and(eq(convTable.ownerId, ownerId), eq(convTable.id, target.conversation.id)));
					announce();
					if (newlyPriority) notifyPriority(db, ownerId, target.conversation.id);
					if (changes) {
						await syncRead(
							db,
							ownerId,
							step.unread ? 'unread' : 'read',
							[{ id: target.conversation.id, at: anchor }],
							opts.beeperSender
						);
					}
				}
				trace.push({
					index: stepIndex,
					id: step.id,
					action: 'conversation.flag',
					status: 'ok',
					durationMs: Math.round(performance.now() - stepStart),
					summary,
					...(!opts.dryRun &&
						parts.length && {
							outcomes: [{ kind: 'flag', what: 'flagged', conversationId: target.conversation.id }]
						})
				});
				continue;
			}

			if (step.action === 'message.send') {
				if (!opts.dryRun && waited && !wrote && (await answered())) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.send',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'You have replied'
					});
					continue;
				}
				wrote = true;
				const explicitConv = step.conversationId
					? renderTemplate(step.conversationId, ctx).trim()
					: undefined;
				const conv = await resolveTargetConversation(db, ownerId, target, explicitConv);
				const text = renderTemplate(step.text, ctx).trim();
				if (!conv || !text) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.send',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: !conv ? 'No direct conversation found for target' : 'Empty message text'
					});
					continue;
				}
				const preview = `Send message on ${conv.channel}: “${text.slice(0, 120)}”`;
				previews.push(preview);

				if (opts.dryRun) {
					if (step.id) stepsState[step.id] = { conversationId: conv.id, text, dryRun: true };
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.send',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview
					});
					continue;
				}

				const beeper = opts.beeperSender ?? (await senderFor(db, ownerId));
				if (!beeper) {
					throw new Error('Sending is switched off or not configured in Settings → Channels.');
				}
				const dedupeBase =
					computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now) ??
					`${ruleId}:send:${conv.id}:${target.message?.id ?? today}`;
				const outboxId = deterministicActionId('rule-send', dedupeBase);
				const replyToId =
					step.replyToLatest && target.message && !target.message.fromMe
						? target.message.id
						: undefined;

				try {
					await ensureAutomatedRecipientAllowed(db, ownerId, conv.id);
					const out = await sendMessage(
						db,
						ownerId,
						{ id: outboxId, conversationId: conv.id, text, replyToId },
						beeper,
						opts.now
					);
					if (out.state !== 'failed') readSoon();
					announce();
					if (step.id) stepsState[step.id] = { id: out.id, state: out.state };
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.send',
						status: out.state === 'failed' ? 'error' : 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: out.state === 'failed' ? (out.problem ?? 'Send failed') : preview,
						...(out.state === 'failed' && { error: out.problem ?? 'Send failed' }),
						outcomes: [
							{
								kind: 'message',
								what: out.state === 'failed' ? 'failed' : 'sent',
								conversationId: conv.id
							}
						]
					});
				} catch (err) {
					if (err instanceof Refused) {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: 'message.send',
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: err.message
						});
						continue;
					}
					throw err;
				}
				continue;
			}

			if (step.action === 'message.schedule') {
				if (!opts.dryRun && waited && !wrote && (await answered())) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.schedule',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'You have replied'
					});
					continue;
				}
				wrote = true;
				const explicitConv = step.conversationId
					? renderTemplate(step.conversationId, ctx).trim()
					: undefined;
				const conv = await resolveTargetConversation(db, ownerId, target, explicitConv);
				const text = renderTemplate(step.text, ctx).trim();
				if (!conv || !text) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.schedule',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: !conv ? 'No direct conversation found for target' : 'Empty message text'
					});
					continue;
				}
				const wantedAt = step.inMinutes
					? new Date(opts.now.getTime() + step.inMinutes * 60_000)
					: new Date(renderTemplate(step.at!, ctx).trim());
				if (Number.isNaN(wantedAt.getTime())) {
					throw new Error('message.schedule computed an invalid target datetime.');
				}
				const preview = `Schedule message on ${conv.channel} for ${wantedAt.toISOString()}: “${text.slice(0, 100)}”`;
				previews.push(preview);

				if (opts.dryRun) {
					if (step.id) {
						stepsState[step.id] = {
							conversationId: conv.id,
							wantedAt: wantedAt.toISOString(),
							dryRun: true
						};
					}
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.schedule',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview
					});
					continue;
				}

				const dedupeBase =
					computeDedupeKey(ruleId, config, step.dedupeKey, target, ctx, opts.now) ??
					`${ruleId}:sched:${conv.id}:${target.message?.id ?? today}`;
				const outboxId = deterministicActionId('rule-sched', dedupeBase);

				try {
					await ensureAutomatedRecipientAllowed(db, ownerId, conv.id);
					const out = await scheduleMessage(
						db,
						ownerId,
						{ id: outboxId, conversationId: conv.id, text, at: wantedAt },
						opts.now
					);
					announce();
					if (step.id) {
						stepsState[step.id] = {
							id: out.id,
							state: out.state,
							sendAt: out.sendAt?.toISOString()
						};
					}
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.schedule',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview,
						outcomes: [{ kind: 'message', what: 'scheduled', conversationId: conv.id }]
					});
				} catch (err) {
					if (err instanceof Refused) {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: 'message.schedule',
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: err.message
						});
						continue;
					}
					throw err;
				}
				continue;
			}

			if (step.action === 'message.react') {
				if (!target.conversation || !target.message) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.react',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'No target message to react to'
					});
					continue;
				}
				const preview = `${step.on ? 'React' : 'Remove reaction'} ${step.reaction} on ${target.conversation.channel}`;
				previews.push(preview);
				if (opts.dryRun) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.react',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview
					});
					continue;
				}

				const [msgRow] = await db
					.select({ myReactions: messageTable.myReactions })
					.from(messageTable)
					.where(
						and(
							eq(messageTable.ownerId, ownerId),
							eq(messageTable.conversationId, target.conversation.id),
							eq(messageTable.id, target.message.id)
						)
					);
				if (
					msgRow &&
					((step.on && msgRow.myReactions.includes(step.reaction)) ||
						(!step.on && !msgRow.myReactions.includes(step.reaction)))
				) {
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.react',
						status: 'skipped',
						durationMs: Math.round(performance.now() - stepStart),
						summary: 'Reaction already applied'
					});
					continue;
				}

				const beeper = opts.beeperSender ?? (await senderFor(db, ownerId));
				if (!beeper) {
					throw new Error('Sending is switched off or not configured in Settings → Channels.');
				}
				try {
					await reactTo(
						db,
						ownerId,
						{
							conversationId: target.conversation.id,
							messageId: target.message.id,
							key: step.reaction,
							on: step.on
						},
						beeper,
						opts.now
					);
					readSoon();
					announce();
					trace.push({
						index: stepIndex,
						id: step.id,
						action: 'message.react',
						status: 'ok',
						durationMs: Math.round(performance.now() - stepStart),
						summary: preview,
						outcomes: [{ kind: 'message', what: 'reacted', conversationId: target.conversation.id }]
					});
				} catch (err) {
					if (err instanceof Refused) {
						trace.push({
							index: stepIndex,
							id: step.id,
							action: 'message.react',
							status: 'skipped',
							durationMs: Math.round(performance.now() - stepStart),
							summary: err.message
						});
						continue;
					}
					throw err;
				}
			}
		}
	}

	try {
		await execList(config.steps);
		const finishedAt = new Date();
		// 'skipped' when nothing came of it, so it does not count towards the daily limit.
		const effects = trace.filter((s) => !PASSIVE_STEPS.has(s.action));
		const acted = effects.some((s) => s.status === 'ok');
		const status: DryRunTargetResult['status'] =
			!acted && (stopped || effects.some((s) => s.status === 'skipped')) ? 'skipped' : 'ok';
		if (!opts.dryRun) {
			await recordRun(db, ownerId, {
				id: runId,
				reason: target.reason,
				ruleId,
				triggerKind,
				targetKind: target.targetKind,
				targetId: target.targetId,
				targetLabel: target.targetLabel,
				status,
				dryRun: false,
				stepsTrace: traced(),
				startedAt,
				finishedAt
			});
			await audit(db, {
				who: { kind: 'agent', id: ruleId, name: `rule:${config.name}`, ownerId, scopes: [] },
				action: `automation.${triggerKind}`,
				target: target.targetId,
				result: 'ok',
				detail: { steps: executedCount }
			});
		}
		return {
			targetKind: target.targetKind,
			targetId: target.targetId,
			targetLabel: target.targetLabel,
			reason: target.reason,
			status,
			steps: trace,
			previews
		};
	} catch (err) {
		const finishedAt = new Date();
		const message = err instanceof Error ? err.message : 'Automation step failed';
		// So the run shows which step it stopped at.
		if (current && !trace.some((t) => t.index === current!.index)) {
			trace.push({
				index: current.index,
				id: current.step.id,
				action: current.step.action,
				status: 'error',
				durationMs: 0,
				error: message.slice(0, 300)
			});
		}
		if (!opts.dryRun) {
			await recordRun(db, ownerId, {
				id: runId,
				reason: target.reason,
				ruleId,
				triggerKind,
				targetKind: target.targetKind,
				targetId: target.targetId,
				targetLabel: target.targetLabel,
				status: 'error',
				dryRun: false,
				stepsTrace: traced(),
				error: message,
				startedAt,
				finishedAt
			});
			await audit(db, {
				who: { kind: 'agent', id: ruleId, name: `rule:${config.name}`, ownerId, scopes: [] },
				action: `automation.${triggerKind}`,
				target: target.targetId,
				result: 'failed',
				detail: { steps: executedCount }
			});
		}
		return {
			targetKind: target.targetKind,
			targetId: target.targetId,
			targetLabel: target.targetLabel,
			reason: target.reason,
			status: 'error',
			steps: trace,
			previews,
			error: message
		};
	}
}

/** Resolves candidate targets for a scheduled/sweep trigger (or manual Test / Run now). */
async function collectSweepTargets(
	db: Db,
	ownerId: string,
	trigger: AutomationTrigger,
	records: { people: Person[]; tasks: Task[] },
	tiers: TierSettings,
	now: Date
): Promise<EvalTarget[]> {
	const out: EvalTarget[] = [];

	if (trigger.kind === 'contact.quiet') {
		const contactDates = await loadLastContact(db, ownerId);

		const candidates: { person: Person; quietDays: number; threshold: number }[] = [];
		for (const p of records.people) {
			if (p.archivedAt) continue;
			// What you set on the person wins over the rule; 0 there means never.
			const byTier = trigger.byTier ?? (trigger.useTierDefault ? EARLIER_TIER_DAYS : undefined);
			const threshold = p.keepInTouchDays ?? (byTier ? byTier[p.tier] : (trigger.days ?? 30));
			if (!threshold || threshold <= 0) continue;
			const last = contactDates[p.id];
			if (!last) continue;
			const quietDays = Math.floor((now.getTime() - last.getTime()) / DAY_MS);
			if (quietDays >= threshold) candidates.push({ person: p, quietDays, threshold });
		}
		// Closest tier first, then longest past due.
		candidates.sort(
			(a, b) =>
				tierRank(tiers, a.person.tier) - tierRank(tiers, b.person.tier) ||
				b.quietDays - b.threshold - (a.quietDays - a.threshold)
		);
		for (const { person, quietDays, threshold } of candidates) {
			out.push({
				targetKind: 'person',
				targetId: person.id,
				targetLabel: displayName(person),
				reason: `${quietDays}d since last contact (cadence ${threshold}d)`,
				person,
				extraContext: { quietDays, cadenceDays: threshold }
			});
		}
		return out;
	}

	if (trigger.kind === 'person.birthday_soon') {
		for (const p of records.people) {
			if (p.archivedAt || !p.birthday) continue;
			const b = nextBirthday(p.birthday, now);
			if (b.inDays <= trigger.days) {
				out.push({
					targetKind: 'person',
					targetId: p.id,
					targetLabel: displayName(p),
					reason: b.inDays === 0 ? 'Birthday is today' : `Birthday in ${b.inDays}d`,
					person: p,
					extraContext: { birthdayInDays: b.inDays }
				});
			}
		}
		return out;
	}

	if (trigger.kind === 'conversation.waiting') {
		const page = await inbox(db, ownerId, {
			kind: 'all',
			channel: 'all',
			unread: false,
			unanswered: trigger.who === 'me',
			search: '',
			limit: 200
		});
		const byPerson = new Map(records.people.map((p) => [p.id, p]));
		for (const { conversation: c, message: m } of page.rows) {
			if (!c.lastAt) continue;
			const waitingOnThem = trigger.who === 'them';
			if (waitingOnThem && m.senderId !== 'me') continue;
			if (!waitingOnThem && !c.unanswered) continue;
			const ageDays = Math.floor((now.getTime() - c.lastAt.getTime()) / DAY_MS);
			if (ageDays < trigger.days) continue;
			const person =
				c.kind === 'direct' && c.participantIds[0] ? byPerson.get(c.participantIds[0]) : undefined;
			out.push({
				targetKind: 'conversation',
				targetId: c.id,
				targetLabel: person ? displayName(person) : c.title || c.channel,
				reason: waitingOnThem
					? `Waiting on them ${ageDays}d (${c.channel})`
					: `Unanswered ${ageDays}d (${c.channel})`,
				person,
				conversation: c,
				extraContext: { waitingDays: ageDays }
			});
		}
		return out;
	}

	if (trigger.kind === 'conversation.active') {
		const since = new Date(now.getTime() - trigger.hours * 3_600_000);
		const said = await db
			.select({
				id: messageTable.conversationId,
				mine: sql<number>`count(*) filter (where ${messageTable.fromMe})`.mapWith(Number),
				all: sql<number>`count(*)`.mapWith(Number)
			})
			.from(messageTable)
			.where(
				and(
					eq(messageTable.ownerId, ownerId),
					gte(messageTable.at, since),
					eq(messageTable.reaction, false),
					eq(messageTable.deleted, false)
				)
			)
			.groupBy(messageTable.conversationId);
		if (!said.length) return out;
		const counts = new Map(said.map((c) => [c.id, c]));
		const page = await inbox(db, ownerId, {
			kind: 'all',
			channel: 'all',
			unread: false,
			unanswered: false,
			search: '',
			only: [...counts.keys()],
			limit: 500
		});
		const byPerson = new Map(records.people.map((p) => [p.id, p]));
		for (const { conversation: c } of page.rows) {
			const n = counts.get(c.id);
			if (!n) continue;
			const person =
				c.kind === 'direct' && c.participantIds[0] ? byPerson.get(c.participantIds[0]) : undefined;
			const who = person
				? person.name.given || displayName(person)
				: c.title || c.unknown?.[0]?.name || c.handle || 'them';
			out.push({
				targetKind: 'conversation',
				targetId: c.id,
				targetLabel: person ? displayName(person) : c.title || c.channel,
				reason: `${n.all} ${n.all === 1 ? 'message' : 'messages'} in the last ${trigger.hours}h`,
				person,
				conversation: c,
				extraContext: {
					who: who.slice(0, 80),
					messagesInWindow: n.all,
					mineInWindow: n.mine,
					theirsInWindow: n.all - n.mine
				}
			});
		}
		return out;
	}

	if (trigger.kind === 'task.expired') {
		const byPerson = new Map(records.people.map((p) => [p.id, p]));
		for (const t of unarchived(records.tasks, records.people)) {
			// A snoozed task was put off on purpose: its days start again when it comes back.
			if (isClosed(t) || isSnoozed(t, now)) continue;
			const src = t.source ?? 'manual';
			if (!trigger.sources.includes(src)) continue;
			if (!trigger.types.includes(t.type)) continue;
			const touched = Math.max(
				t.since.getTime(),
				t.statusChangedAt?.getTime() ?? 0,
				t.snoozedUntil?.getTime() ?? 0
			);
			const ageDays = Math.floor((now.getTime() - touched) / DAY_MS);
			if (ageDays < trigger.days) continue;
			const person = t.personId ? byPerson.get(t.personId) : undefined;
			out.push({
				targetKind: 'task',
				targetId: t.id,
				targetLabel: t.title,
				reason: `Open ${t.type} task is ${ageDays}d old`,
				person,
				task: t,
				extraContext: { taskAgeDays: ageDays }
			});
		}
		return out;
	}

	if (trigger.kind === 'schedule.cron') {
		if (trigger.forEach === 'people') {
			return records.people
				.filter((p) => !p.archivedAt)
				.map((p) => ({
					targetKind: 'person',
					targetId: p.id,
					targetLabel: displayName(p),
					reason: `Scheduled sweep (${trigger.cron})`,
					person: p
				}));
		}
		if (trigger.forEach === 'tasks') {
			const byPerson = new Map(records.people.map((p) => [p.id, p]));
			return unarchived(records.tasks, records.people)
				.filter((t) => !isClosed(t))
				.map((t) => ({
					targetKind: 'task',
					targetId: t.id,
					targetLabel: t.title,
					reason: `Scheduled sweep (${trigger.cron})`,
					person: t.personId ? byPerson.get(t.personId) : undefined,
					task: t
				}));
		}
		if (trigger.forEach === 'conversations') {
			const page = await inbox(db, ownerId, {
				kind: 'all',
				channel: 'all',
				unread: false,
				unanswered: false,
				search: '',
				limit: 100
			});
			const byPerson = new Map(records.people.map((p) => [p.id, p]));
			return page.rows.map(({ conversation: c }) => {
				const person =
					c.kind === 'direct' && c.participantIds[0]
						? byPerson.get(c.participantIds[0])
						: undefined;
				return {
					targetKind: 'conversation',
					targetId: c.id,
					targetLabel: person ? displayName(person) : c.title || c.channel,
					reason: `Scheduled sweep (${trigger.cron})`,
					person,
					conversation: c
				};
			});
		}
		return [
			{
				targetKind: 'sweep',
				targetLabel: 'Workspace sweep',
				reason: `Scheduled (${trigger.cron})`
			}
		];
	}

	// For event-driven rules tested manually via "Test" dry-run, pick recent matching conversations/people.
	if (trigger.kind === 'message.received' || trigger.kind === 'message.sent') {
		const page = await inbox(db, ownerId, {
			kind: 'all',
			channel: 'all',
			unread: false,
			unanswered: trigger.kind === 'message.received',
			search: '',
			limit: 15
		});
		const byPerson = new Map(records.people.map((p) => [p.id, p]));
		return page.rows.map(({ conversation: c, message: m }) => {
			const person =
				c.kind === 'direct' && c.participantIds[0] ? byPerson.get(c.participantIds[0]) : undefined;
			return {
				targetKind: 'conversation',
				targetId: c.id,
				targetLabel: person ? displayName(person) : c.title || c.channel,
				reason: `Recent ${c.channel} conversation`,
				person,
				conversation: c,
				message: {
					id: `${c.id}:${m.at.getTime()}`,
					at: m.at,
					fromMe: m.senderId === 'me',
					reaction: false,
					channel: c.channel,
					hasAttachments: false
				}
			};
		});
	}

	return [];
}

/** Runs a rule for a sweep trigger (or manual Test / Run now). */
export async function executeRuleSweep(
	db: Db,
	ownerId: string,
	ruleId: string,
	config: AutomationConfig,
	opts: ExecuteOptions = {}
): Promise<DryRunTargetResult[]> {
	const now = opts.now ?? new Date();
	const dryRun = !!opts.dryRun;
	const records = await loadRecords(db, ownerId);
	const tiers = await loadTiers(db, ownerId);
	const triggers = triggersOf(config);
	const perDay = config.limits?.perDay;
	let usedToday = !dryRun && perDay ? await countRuleRunsToday(db, ownerId, ruleId, now) : 0;

	const results: DryRunTargetResult[] = [];
	const seenTargets = new Set<string>();

	let failures = 0;
	for (const trigger of triggers) {
		const candidates = await collectSweepTargets(db, ownerId, trigger, records, tiers, now);
		for (const target of candidates) {
			if (opts.onlyTargetId && target.targetId !== opts.onlyTargetId) continue;
			const key = `${target.targetKind}:${target.targetId ?? 'sweep'}`;
			if (seenTargets.has(key)) continue;

			const today = dayKey(now);
			const celContext: Record<string, unknown> = {
				event: { kind: trigger.kind },
				person: personToCel(target.person),
				conversation: conversationToCel(target.conversation),
				task: taskToCel(target.task),
				message: target.message
					? {
							id: target.message.id,
							fromMe: target.message.fromMe,
							reaction: target.message.reaction,
							channel: target.message.channel,
							hasAttachments: target.message.hasAttachments
						}
					: {},
				context: target.extraContext ?? {},
				steps: {},
				today: { date: today, month: today.slice(0, 7) }
			};

			if (!matchesWhen(config, target, celContext)) continue;
			seenTargets.add(key);
			if (nothingNew(ruleId, config, target, celContext, records.tasks, now)) continue;
			if (failures >= MAX_FAILURES_IN_A_ROW) break;

			if (perDay && usedToday >= perDay) {
				results.push({
					targetKind: target.targetKind,
					targetId: target.targetId,
					targetLabel: target.targetLabel,
					reason: target.reason,
					status: 'capped',
					steps: [],
					previews: [`Skipped by daily cap (${perDay}/day)`]
				});
				continue;
			}

			// In dry-run mode, if live agents are opted in, run them on the first matched target only.
			const allowLiveAgents = !dryRun || (!!opts.executeAgentsInDryRun && results.length === 0);
			const ran = await runStepsForTarget(
				db,
				ownerId,
				ruleId,
				config,
				trigger.kind,
				target,
				records,
				tiers,
				{
					dryRun,
					allowLiveAgents,
					fetchImpl: opts.fetchImpl,
					beeperSender: opts.beeperSender,
					now
				}
			);
			results.push(ran);
			if (ran.status === 'ok') usedToday++;
			failures = ran.status === 'error' ? failures + 1 : 0;
		}
	}

	return results;
}

/** Runs a single rule in response to a real-time app event. */
export async function executeRuleForEvent(
	db: Db,
	ruleId: string,
	config: AutomationConfig,
	event: AutomationEventPayload,
	opts: { fetchImpl?: typeof fetch; beeperSender?: BeeperSender; now?: Date } = {}
): Promise<DryRunTargetResult | null> {
	const now = opts.now ?? new Date();
	const triggers = triggersOf(config);
	const matchingTrigger = triggers.find((t) => {
		if (t.kind !== event.kind) return false;
		if (t.kind === 'task.status_changed' && t.to?.length && event.taskStatusTo) {
			return t.to.includes(event.taskStatusTo as never);
		}
		return true;
	});
	if (!matchingTrigger) return null;

	const records = await loadRecords(db, event.ownerId);
	const tiers = await loadTiers(db, event.ownerId);
	let person = event.personId ? records.people.find((p) => p.id === event.personId) : undefined;
	let conv: Conversation | undefined;
	if (event.conversationId) {
		const page = await inbox(db, event.ownerId, {
			kind: 'all',
			channel: 'all',
			unread: false,
			unanswered: false,
			search: '',
			only: [event.conversationId],
			limit: 1
		});
		conv = page.rows[0]?.conversation;
		if (!person && conv?.kind === 'direct' && conv.participantIds[0]) {
			person = records.people.find((p) => p.id === conv!.participantIds[0]);
		}
	}
	const task = event.taskId ? records.tasks.find((t) => t.id === event.taskId) : undefined;
	if (!person && task?.personId) {
		person = records.people.find((p) => p.id === task.personId);
	}

	const target: EvalTarget = {
		targetKind: conv ? 'conversation' : task ? 'task' : person ? 'person' : 'sweep',
		targetId: conv?.id ?? task?.id ?? person?.id,
		targetLabel: person ? displayName(person) : conv?.title || task?.title || event.kind,
		reason: `Triggered by ${event.kind}`,
		person,
		conversation: conv,
		task,
		message: event.message,
		extraContext: event.unlinkedHandle ? { unlinked: event.unlinkedHandle } : undefined
	};

	const today = dayKey(now);
	const celContext: Record<string, unknown> = {
		event: { kind: event.kind },
		person: personToCel(target.person),
		conversation: conversationToCel(target.conversation),
		task: taskToCel(target.task),
		message: target.message
			? {
					id: target.message.id,
					fromMe: target.message.fromMe,
					reaction: target.message.reaction,
					channel: target.message.channel,
					hasAttachments: target.message.hasAttachments
				}
			: {},
		context: target.extraContext ?? {},
		steps: {},
		today: { date: today, month: today.slice(0, 7) }
	};

	if (!matchesWhen(config, target, celContext)) return null;

	const perDay = config.limits?.perDay;
	if (perDay) {
		const used = await countRuleRunsToday(db, event.ownerId, ruleId, now);
		if (used >= perDay) return null;
	}

	return runStepsForTarget(db, event.ownerId, ruleId, config, event.kind, target, records, tiers, {
		dryRun: false,
		allowLiveAgents: true,
		fetchImpl: opts.fetchImpl,
		beeperSender: opts.beeperSender,
		now
	});
}

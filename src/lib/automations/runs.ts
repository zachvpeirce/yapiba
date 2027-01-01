/**
 * What a run did and saw, as kept in its trace. Pure: screens and the server both read it.
 * Message text is never kept here, only ids.
 */
import type { AutomationConfig, AutomationStep } from './schema.ts';

export type RunOutcome = {
	kind: 'task' | 'proposal' | 'draft' | 'flag' | 'message' | 'person';
	what:
		| 'created'
		| 'duplicate'
		| 'already-open'
		| 'closed'
		| 'changed'
		| 'snoozed'
		| 'woken'
		| 'saved'
		| 'flagged'
		| 'sent'
		| 'scheduled'
		| 'failed'
		| 'reacted'
		| 'noted';
	taskId?: string;
	conversationId?: string;
	personId?: string;
	/** A task's title or a contact's name, as it was then. */
	label?: string;
};

export type MessageRef = { conversationId: string; id: string };

export type Threshold = { option?: string; op: string; value: number };

export type DecisionScore = {
	key: string;
	value: number | Record<string, number>;
	/** What the rule's own conditions compare it with. */
	thresholds: Threshold[];
};

const WORDS: Record<RunOutcome['kind'], Partial<Record<RunOutcome['what'], string>>> = {
	task: {
		created: 'Task added',
		duplicate: 'Task skipped, added before',
		'already-open': 'Task skipped, one is open',
		closed: 'Task closed',
		changed: 'Task changed',
		snoozed: 'Task snoozed',
		woken: 'Task woken'
	},
	proposal: { created: 'Proposal made', duplicate: 'Proposed before' },
	draft: { saved: 'Draft saved' },
	flag: { flagged: 'Chat flagged' },
	message: {
		sent: 'Message sent',
		scheduled: 'Message scheduled',
		failed: 'Message failed',
		reacted: 'Reaction sent'
	},
	person: { changed: 'Contact changed', noted: 'Note added' }
};

export const outcomeText = (o: RunOutcome) => WORDS[o.kind][o.what] ?? `${o.kind} ${o.what}`;

const MOST_SOURCES = 5;

/**
 * The transcript lines a model says it relied on, from 1. Nothing at all unless every one is a
 * line it was given: a wrong quote is worse than none.
 */
export function sourceLines(value: unknown, lines: number): number[] | undefined {
	const said =
		typeof value === 'string' && /^\s*#?\d+(\s*,\s*#?\d+)*\s*$/.test(value)
			? value.split(',').map((part) => Number(part.replace('#', '')))
			: Array.isArray(value)
				? value
				: [value];
	const ok =
		said.length > 0 &&
		said.length <= MOST_SOURCES &&
		said.every((n) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= lines);
	return ok ? [...new Set(said as number[])] : undefined;
}

const MOST_FIELDS = 20;
const MOST_TEXT = 1000;

const cut = (text: string) => (text.length > MOST_TEXT ? `${text.slice(0, MOST_TEXT)}…` : text);

/**
 * A model's answer as it is kept with the run: bounded, and without the raw reply when it was
 * read into fields. It can repeat message text, so it goes when the run does.
 */
export function keptOutput(output: Record<string, unknown>): Record<string, unknown> {
	const entries = Object.entries(output);
	const fields = entries.length > 1 ? entries.filter(([key]) => key !== 'text') : entries;
	return Object.fromEntries(
		fields.slice(0, MOST_FIELDS).map(([key, value]) => {
			if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
				return [key, value];
			}
			return [key, cut(typeof value === 'string' ? value : (JSON.stringify(value) ?? ''))];
		})
	);
}

function conditions(steps: AutomationStep[]): string[] {
	return steps.flatMap((step) => [
		...(step.if ? [step.if] : []),
		...(step.action === 'branch'
			? [
					...step.cases.flatMap((c) => [c.if, ...conditions(c.steps)]),
					...conditions(step.else ?? [])
				]
			: [])
	]);
}

/** The numbers a decision step's scores are held against, read from the rule's conditions. */
export function decisionScores(
	config: AutomationConfig,
	stepId: string | undefined,
	output: Record<string, unknown>
): DecisionScore[] {
	const all = stepId ? conditions(config.steps) : [];
	return Object.entries(output).flatMap(([key, value]) => {
		if (typeof value !== 'number' && (typeof value !== 'object' || !value)) return [];
		const used = new RegExp(
			`\\bsteps\\.${escape(stepId ?? '')}\\.${escape(key)}(?:\\.(\\w+))?\\s*(<=|>=|==|!=|<|>)\\s*(-?\\d+(?:\\.\\d+)?)`,
			'g'
		);
		const thresholds = all.flatMap((condition) =>
			[...condition.matchAll(used)].map(([, option, op, number]) => ({
				...(option && { option }),
				op,
				value: Number(number)
			}))
		);
		return [{ key, value: value as DecisionScore['value'], thresholds }];
	});
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

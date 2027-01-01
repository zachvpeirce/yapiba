/**
 * What an agent may ask for. It never changes a person or a task: it adds a task of type
 * 'proposal' that waits in To do. Only the user's own tap on Apply makes the change, and that
 * is done by their screen and saved like any other edit. Decline closes it as "won't do".
 */
import { createHash } from 'node:crypto';
import { displayName } from '../contact.ts';
import { isClosed } from '../rules.ts';
import type { Origin, Person, Priority, Task, Tier } from '../types.ts';
import type { Db } from './db/index.ts';
import type { AgentChange } from './local-agents/changes.ts';
import { load, save } from './records.ts';
import type { SettingsChange } from './settingsChange.ts';

/** Open proposals one agent may have at once, and all together, so a loop cannot flood the board. */
export const OPEN_PER_AGENT = 20;
export const OPEN_IN_ALL = 100;

export class Declined extends Error {}

export type ProposalInput = {
	by: string;
	/** From the agent, so asking twice for the same thing adds one. */
	key?: string;
	reason: string;
	/** The chat it came from, so it can be opened from the proposal. */
	conversationId?: string;
	/** Set when a rule proposed it. */
	madeBy?: { ruleId: string; origin: Origin };
} & (
	| {
			kind: 'task';
			title: string;
			personId?: string;
			priority: Priority;
			dueOn?: string;
			opener?: string;
	  }
	| { kind: 'note'; personId: string; note: string }
	| { kind: 'tier'; personId: string; tier: Tier }
	| { kind: 'rule'; ruleId?: string; ruleName: string; ruleYaml: string }
	| { kind: 'local-agent'; agentName: string; change: AgentChange }
	| { kind: 'settings'; change: SettingsChange }
);

const idFor = (by: string, key: string) =>
	`proposal-${createHash('sha256').update(`${by}\n${key}`).digest('hex').slice(0, 24)}`;

export async function propose(db: Db, ownerId: string, input: ProposalInput) {
	const { people, tasks } = await load(db, ownerId);
	const open = tasks.filter((t) => t.type === 'proposal' && !isClosed(t) && !t.archivedAt);
	if (
		open.length >= OPEN_IN_ALL ||
		open.filter((t) => t.proposal?.by === input.by).length >= OPEN_PER_AGENT
	)
		throw new Declined('Too many proposals are waiting. The user has to look at them first.');

	let who: Person | undefined;
	if ('personId' in input && input.personId) {
		who = people.find((p) => p.id === input.personId && !p.archivedAt);
		if (!who) throw new Declined('There is no such person.');
	}
	const name = who ? displayName(who) : '';
	const id = input.key ? idFor(input.by, input.key) : `proposal-${crypto.randomUUID()}`;

	const base = {
		id,
		type: 'proposal' as const,
		personId: who?.id,
		conversationId: input.conversationId,
		...input.madeBy,
		reason: input.reason,
		assignee: 'me',
		since: new Date(),
		status: 'todo' as const
	};
	// For a note or a tier the title is ours, so an agent cannot dress a change up as something else.
	const record: Task =
		input.kind === 'local-agent' || input.kind === 'settings'
			? {
					...base,
					title:
						input.kind === 'settings'
							? 'Change settings'
							: `${input.change.agentId ? 'Change' : 'Add'} local agent “${input.agentName}”`,
					priority: 'Medium',
					proposal: { by: input.by, kind: input.kind, changeJson: JSON.stringify(input.change) }
				}
			: input.kind === 'task'
				? {
						...base,
						title: input.title,
						priority: input.priority,
						dueOn: input.dueOn,
						opener: input.opener,
						proposal: { by: input.by, kind: 'task' }
					}
				: input.kind === 'note'
					? {
							...base,
							title: `Add a note to ${name}`,
							priority: 'Low',
							proposal: { by: input.by, kind: 'note', note: input.note }
						}
					: input.kind === 'tier'
						? {
								...base,
								title: `Move ${name} to ${input.tier}`,
								priority: 'Low',
								proposal: { by: input.by, kind: 'tier', tier: input.tier }
							}
						: {
								...base,
								title: input.ruleId
									? `Update rule “${input.ruleName}”`
									: `Add rule “${input.ruleName}”`,
								priority: 'Medium',
								proposal: {
									by: input.by,
									kind: 'rule',
									ruleId: input.ruleId,
									ruleYaml: input.ruleYaml
								}
							};

	const [result] = await save(db, ownerId, [{ kind: 'task', version: 0, record }]);
	if (result.ok) return { id, added: true };
	if (result.why === 'conflict' && input.key) return { id, added: false };
	throw new Declined('That could not be saved.');
}

/** Used by tests: how many are waiting for the user. */
export async function waiting(db: Db, ownerId: string) {
	const { tasks } = await load(db, ownerId);
	return tasks.filter((t) => t.type === 'proposal' && !isClosed(t));
}

import { resolve } from '$app/paths';
import type { RunOutcome } from './automations/runs.ts';
import { targetOf } from './rules.ts';
import type { Task } from './types.ts';

/** The screen where this task can be acted on, if it has one. */
export function taskHref(task: Task): string | undefined {
	const target = targetOf(task);
	if (!target) return undefined;
	if (target.view === 'profile') return resolve('/people/[id]', { id: target.personId });
	const chat = encodeURIComponent(target.conversationId);
	// With no contact the chat is its own screen.
	const source = task.origin?.messageIds?.[0];
	const at = source ? `&message=${encodeURIComponent(source)}` : '';
	return `${resolve('/thread/[id]', { id: target.personId ?? target.conversationId })}?chat=${chat}${at}`;
}

/** A chat by itself, whoever it is with. A linked one moves to its contact's screen. */
export function chatHref(conversationId: string): string {
	const chat = encodeURIComponent(conversationId);
	return `${resolve('/thread/[id]', { id: conversationId })}?chat=${chat}`;
}

/** A rule's run in its history. */
export const runHref = (ruleId: string, runId: string) =>
	`${resolve('/settings/rules')}?rule=${encodeURIComponent(ruleId)}&run=${encodeURIComponent(runId)}`;

export function outcomeHref(o: RunOutcome): string | undefined {
	if (o.taskId) return `${resolve('/tasks')}?task=${encodeURIComponent(o.taskId)}`;
	if (o.personId) return resolve('/people/[id]', { id: o.personId });
	return o.conversationId ? chatHref(o.conversationId) : undefined;
}

/** A group opened from one person's screen remembers the way back. */
export function groupHref(groupId: string, personId: string, fromPeople: boolean): string {
	const back = new URLSearchParams({ from: personId, ...(fromPeople && { section: 'people' }) });
	return `${resolve('/group/[id]', { id: groupId })}?${back}`;
}

import { resolve } from '$app/paths';
import { targetOf } from './rules.ts';
import type { Task } from './types.ts';

/** The screen where this task can be acted on, if it has one. */
export function taskHref(task: Task): string | undefined {
	const target = targetOf(task);
	if (!target) return undefined;
	if (target.view === 'profile') return resolve('/people/[id]', { id: target.personId });
	const chat = encodeURIComponent(target.conversationId);
	// With no contact the chat is its own screen.
	return `${resolve('/thread/[id]', { id: target.personId ?? target.conversationId })}?chat=${chat}`;
}

/** A group opened from one person's screen remembers the way back. */
export function groupHref(groupId: string, personId: string, fromPeople: boolean): string {
	const back = new URLSearchParams({ from: personId, ...(fromPeople && { section: 'people' }) });
	return `${resolve('/group/[id]', { id: groupId })}?${back}`;
}

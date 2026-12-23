/**
 * The one-tap things you can do to a task, each with Undo. Rows, cards and the task panel all go
 * through here.
 */
import { snoozeTime, wakeText, type Snooze } from './rules.ts';
import { data, setStatus, snooze, unsnooze } from './store.svelte.ts';
import { offerUndo } from './undo.svelte.ts';

const find = (id: string) => data.tasks.find((t) => t.id === id);

/** Remembers how a task stands, and gives back the way to put it so again. */
function keep(id: string) {
	const task = find(id)!;
	const { status, snoozedUntil, wakeOnReply } = task;
	return () => {
		const found = find(id);
		if (found) Object.assign(found, { status, snoozedUntil, wakeOnReply });
	};
}

export function finishTask(id: string, status: 'done' | 'wont-do') {
	const task = find(id);
	if (!task) return;
	const undo = keep(id);
	setStatus(id, status);
	offerUndo(status === 'done' ? `Done: ${task.title}` : `Set aside: ${task.title}`, undo, {
		tone: status === 'done' ? 'done' : 'default'
	});
}

export function reopenTask(id: string) {
	const task = find(id);
	if (!task) return;
	const undo = keep(id);
	setStatus(id, 'todo');
	offerUndo(`Reopened: ${task.title}`, undo);
}

/** A preset or a time of your choosing. "Until they reply" falls back to next week. */
export function snoozeTask(id: string, when: Snooze | Date, untilReply = false) {
	if (!find(id)) return;
	const undo = keep(id);
	const until = when instanceof Date ? when : snoozeTime(when, new Date());
	snooze(id, until, untilReply);
	offerUndo(
		untilReply
			? `Snoozed until they reply, or ${wakeText(until)}`
			: `Snoozed until ${wakeText(until)}`,
		undo
	);
}

export function wakeTask(id: string) {
	if (!find(id)) return;
	const undo = keep(id);
	unsnooze(id);
	offerUndo('Back in To do', undo);
}

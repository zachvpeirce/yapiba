/**
 * Pure helpers deciding which contact tasks deserve attention in the chat header vs InboxList.
 * Keeps lists calm: InboxList surfaces a task only when it is due/past-due, in progress,
 * or recently created / status-changed (persisted via `task.statusChangedAt`).
 */
import { columnOf, dayKey, isActive, unarchived, urgency } from './rules.ts';
import type { Person, Task } from './types.ts';

const RECENT_MS = 24 * 60 * 60 * 1000;

export type TaskSignalKind = 'past-due' | 'due-today' | 'in-progress' | 'status-changed' | 'recent';

export type TaskSignal = {
	task: Task;
	kind: TaskSignalKind;
};

/** Active (To do / Doing) tasks for one contact, ordered by urgency. */
export function activeContactTasks(
	tasks: Task[],
	people: Person[],
	personId: string,
	now: Date
): Task[] {
	return unarchived(tasks, people)
		.filter((t) => t.personId === personId && isActive(t, now))
		.sort(urgency(now));
}

/** Snoozed (Later) tasks for one contact, ordered by wake time. */
export function snoozedContactTasks(
	tasks: Task[],
	people: Person[],
	personId: string,
	now: Date
): Task[] {
	return unarchived(tasks, people)
		.filter((t) => t.personId === personId && columnOf(t, now) === 'later')
		.sort((a, b) => (a.snoozedUntil?.getTime() ?? 0) - (b.snoozedUntil?.getTime() ?? 0));
}

function pickTopSignal(
	active: Task[],
	today: string,
	cutoff: number,
	now: Date,
	touchedAt?: Record<string, number>
): TaskSignal | undefined {
	if (!active.length) return undefined;

	const pastDue = active.find((t) => t.dueOn && t.dueOn < today);
	if (pastDue) return { task: pastDue, kind: 'past-due' };

	const dueToday = active.find((t) => t.dueOn === today);
	if (dueToday) return { task: dueToday, kind: 'due-today' };

	const inProgress = active.find((t) => t.status === 'doing');
	if (inProgress) return { task: inProgress, kind: 'in-progress' };

	const changed = active.find((t) => {
		const persisted = t.statusChangedAt?.getTime();
		const session = touchedAt?.[t.id];
		return (
			(persisted !== undefined && persisted >= cutoff) ||
			(session !== undefined && session >= cutoff)
		);
	});
	if (changed) return { task: changed, kind: 'status-changed' };

	const recent = active.find((t) => {
		if (t.type === 'reply' && !t.dueOn) return false;
		const createdRecently = t.since.getTime() >= cutoff;
		const wokeRecently =
			!!t.snoozedUntil && t.snoozedUntil <= now && t.snoozedUntil.getTime() >= cutoff;
		return createdRecently || wokeRecently;
	});
	if (recent) return { task: recent, kind: 'recent' };

	return undefined;
}

/**
 * Computes the top inbox task signal for every contact in a single O(P + T log T) pass,
 * avoiding repeated `unarchived()` scans per list row.
 */
export function buildInboxTaskSignals(
	tasks: Task[],
	people: Person[],
	now: Date,
	touchedAt?: Record<string, number>
): Map<string, TaskSignal> {
	const byPerson = new Map<string, Task[]>();
	for (const t of unarchived(tasks, people)) {
		if (!t.personId || !isActive(t, now)) continue;
		const list = byPerson.get(t.personId);
		if (list) list.push(t);
		else byPerson.set(t.personId, [t]);
	}
	const signals = new Map<string, TaskSignal>();
	if (!byPerson.size) return signals;

	const today = dayKey(now);
	const cutoff = now.getTime() - RECENT_MS;
	const compare = urgency(now);
	for (const [personId, list] of byPerson) {
		list.sort(compare);
		const sig = pickTopSignal(list, today, cutoff, now, touchedAt);
		if (sig) signals.set(personId, sig);
	}
	return signals;
}

/**
 * Returns the single highest-signal task for a contact in the Messages list, or undefined
 * when the list row should stay quiet.
 *
 * Priority order:
 * 1. Past due date (`dueOn < today`)
 * 2. Due today (`dueOn === today`)
 * 3. Actively in progress (`status === 'doing'`)
 * 4. Status changed within 24h (`statusChangedAt` persisted on the task, or in-session touch)
 * 5. Created or woken from snooze within 24h (skipping undated generic `reply` tasks,
 *    because the inbox row already shows the unanswered dot for those)
 */
export function inboxTaskSignal(
	tasks: Task[],
	people: Person[],
	personId: string,
	now: Date,
	touchedAt?: Record<string, number>
): TaskSignal | undefined {
	const active = activeContactTasks(tasks, people, personId, now);
	return pickTopSignal(active, dayKey(now), now.getTime() - RECENT_MS, now, touchedAt);
}

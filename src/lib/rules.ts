/** Pure rules. No UI and no storage, so they can move to the server unchanged. */
import { general, zonedFormat } from './general.ts';
import { plainText } from './plain.ts';
import type { Person, Priority, Status, Task, TaskType } from './types.ts';

export type Snooze = 'later' | 'tomorrow' | 'next-week';

export const MORNING_HOUR = 8;
const MINUTE = 60_000;
const HOUR = 3_600_000;
const PRIORITY = { High: 0, Medium: 1, Low: 2 };

const ZONED_PARTS_FMT = zonedFormat('en-US', {
	hourCycle: 'h23',
	year: 'numeric',
	month: 'numeric',
	day: 'numeric',
	hour: 'numeric',
	minute: 'numeric'
});
const DUE_PAST_FMT = new Intl.DateTimeFormat('en-US', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC'
});
const DUE_FUTURE_FMT = new Intl.DateTimeFormat('en-US', {
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC'
});
const DAY_SAME_YEAR_FMT = zonedFormat(undefined, {
	weekday: 'short',
	month: 'short',
	day: 'numeric'
});
const DAY_OTHER_YEAR_FMT = zonedFormat(undefined, {
	weekday: 'short',
	month: 'short',
	day: 'numeric',
	year: 'numeric'
});
const TIME_FMT = zonedFormat(undefined, {
	hour: 'numeric',
	minute: '2-digit'
});
const WAKE_FMT = zonedFormat(undefined, {
	weekday: 'short',
	hour: 'numeric',
	minute: '2-digit'
});

function zonedParts(at: Date) {
	const parts = ZONED_PARTS_FMT().formatToParts(at);
	const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
	return {
		year: get('year'),
		month: get('month'),
		day: get('day'),
		hour: get('hour'),
		minute: get('minute')
	};
}

export function snoozeTime(choice: Snooze, now: Date): Date {
	if (choice === 'later') return new Date(now.getTime() + 3 * HOUR);
	const { year, month, day } = zonedParts(now);
	const today = new Date(Date.UTC(year, month - 1, day));
	const toMonday = 7 - ((today.getUTCDay() + 6) % 7);
	today.setUTCDate(today.getUTCDate() + (choice === 'tomorrow' ? 1 : toMonday));
	return morningOf(today.toISOString().slice(0, 10))!;
}

/** Today's date in the home time zone, as YYYY-MM-DD. `offset` counts days from now. */
export function dayKey(now: Date, offset = 0): string {
	const { year, month, day } = zonedParts(now);
	return new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
}

/** Kind wording: a past date is stated, not scolded. */
export function dueText(dueOn: string, now: Date): string {
	const today = dayKey(now);
	if (dueOn === today) return 'Due today';
	if (dueOn === dayKey(now, 1)) return 'Due tomorrow';
	const past = dueOn < today;
	const date = (past ? DUE_PAST_FMT : DUE_FUTURE_FMT).format(new Date(`${dueOn}T00:00:00Z`));
	return `${past ? 'Was due' : 'Due'} ${date}`;
}

/** How close a due date is, which is what colours a task: under three days counts as soon. */
export type DueState = 'none' | 'later' | 'soon' | 'past';

export function dueState(dueOn: string | undefined, now: Date): DueState {
	if (!dueOn) return 'none';
	if (dueOn < dayKey(now)) return 'past';
	return dueOn < dayKey(now, 3) ? 'soon' : 'later';
}

/** Finished with, one way or the other. */
export function isClosed(task: Task): boolean {
	return task.status === 'done' || task.status === 'wont-do';
}

/** Leaves out archived tasks, and every task about an archived person. */
export function unarchived(tasks: Task[], people: Person[]): Task[] {
	const hidden = new Set(people.filter((p) => p.archivedAt).map((p) => p.id));
	return tasks.filter((t) => !t.archivedAt && !(t.personId && hidden.has(t.personId)));
}

export type Filter = { type: TaskType | 'all'; priority: Priority | 'all'; assignee: string };

export function matches(task: Task, filter: Filter): boolean {
	return (
		(filter.type === 'all' || task.type === filter.type) &&
		(filter.priority === 'all' || task.priority === filter.priority) &&
		(filter.assignee === 'all' || task.assignee === filter.assignee)
	);
}

/** Open, but put off until later. */
export function isSnoozed(task: Task, now: Date): boolean {
	return !isClosed(task) && !!task.snoozedUntil && task.snoozedUntil > now;
}

/** Open and asking for attention. */
export function isActive(task: Task, now: Date): boolean {
	return !isClosed(task) && !isSnoozed(task, now);
}

/** Snoozed tasks, the next to come back first. */
export const bySnoozeEnd = (a: Task, b: Task): number =>
	(a.snoozedUntil?.getTime() ?? 0) - (b.snoozedUntil?.getTime() ?? 0);

/** There used to be a "Doing" status. Old records, rules and agent calls may still say it. */
export const currentStatus = (status: Status | 'doing'): Status =>
	status === 'doing' ? 'todo' : status;

/** The morning of a day given as YYYY-MM-DD, in the home time zone. */
export const morningOf = (day: string): Date | undefined =>
	fromHomeInput(`${day}T${String(MORNING_HOUR).padStart(2, '0')}:00`);

/**
 * Anything due by today first; then priority, then the nearer due date (undated last),
 * then how long it has waited.
 */
export function urgency(now: Date) {
	const today = dayKey(now);
	const due = (t: Task) => (t.dueOn && t.dueOn <= today ? 0 : 1);
	return (a: Task, b: Task): number =>
		due(a) - due(b) ||
		PRIORITY[a.priority] - PRIORITY[b.priority] ||
		(a.dueOn ?? '9999').localeCompare(b.dueOn ?? '9999') ||
		a.since.getTime() - b.since.getTime();
}

/** Where a task is acted on. Checking who a handle belongs to happens on the profile. */
export function targetOf(task: Task) {
	// A chat can always be opened. Checking who someone is happens on their profile, if there is one.
	if (task.conversationId && (task.type !== 'identity' || !task.personId)) {
		return {
			view: 'messages' as const,
			personId: task.personId,
			conversationId: task.conversationId
		};
	}
	return task.personId ? { view: 'profile' as const, personId: task.personId } : undefined;
}

/**
 * Whether a conversation is waiting on you. `skippedAt` is when "no reply needed" was just
 * tapped, before the server's answer is back; `never` is the contact's or sender's setting.
 */
/**
 * The line a network leaves for a call that connected: it says how long it lasted. Written so
 * that JavaScript and Postgres read it the same way. A missed call has no length.
 */
export const CALL_TAKEN =
	'^((incoming|outgoing) )?((voice|video|audio) )?call [•·] ' +
	'([0-9]+ ?(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)[ ,]*(and )?)+$';

export const callTaken = (text: string) => new RegExp(CALL_TAKEN, 'i').test(text);

/**
 * A reaction some networks deliver as an ordinary message: "Reacted 😊 to “…”", or an iPhone's
 * "Liked “…”". "Questioned “…”" is left as a message, since it asks something.
 */
const REACTION_LINE =
	/^(reacted .{1,16}? to (["“]|an? )|(liked|loved|disliked|laughed at|emphasi[sz]ed) (["“][\s\S]*["”]$|an? (image|photo|video|movie|attachment|audio message)$))/i;

/** Whether a message is a reaction: said to be one by its network, or worded as one. */
export const isReaction = (m: { text: string; reaction?: boolean }) =>
	!!m.reaction || REACTION_LINE.test(plainText(m.text).trim());

/**
 * The words a reaction written out as text quotes: those of the message it is on. A network may
 * cut them short with "…". One on a picture quotes nothing.
 */
export const quotedBy = (text: string): string | undefined => /["“]([\s\S]*)["”]/.exec(text)?.[1];

/**
 * Whether a chat offers "never needs a reply": not for someone in a close tier. The profile can
 * set it for anyone.
 */
export const offersNever = (tier?: { close: boolean }) => !tier?.close;

export const awaitsReply = (
	c: { unanswered?: boolean; flagged?: boolean; lastAt?: Date },
	never: boolean,
	skippedAt?: number
): boolean =>
	(!!c.flagged || (!!c.unanswered && !never)) && !((skippedAt ?? -1) >= (c.lastAt?.getTime() ?? 0));

/** Takes a proposal back, given the task and person as they are now (a refresh replaces both). */
export type UndoProposal = (task: Task | undefined, person: Person | undefined) => void;

/**
 * Carries out an agent's proposal, once you tap Apply. Changes the person or the task in place,
 * as your own edit would, and closes it. Gives back how to take it back, or nothing when nothing
 * was done: a proposal that is closed, archived, or aimed at someone who is gone or archived is
 * left alone. Taking it back removes only what this added (the note by its id, the tier only if
 * it is still the proposed one), so anything you changed meanwhile stays. It is given the task
 * and person again when it runs, since the screen may have loaded fresh copies in between.
 */
export function applyProposal(
	task: Task,
	person: Person | undefined,
	now: Date,
	newId: () => string
): UndoProposal | undefined {
	const p = task.proposal;
	if (task.type !== 'proposal' || !p || isClosed(task) || task.archivedAt) return undefined;
	const was = {
		type: task.type,
		proposal: p,
		status: task.status,
		snoozedUntil: task.snoozedUntil,
		wakeOnReply: task.wakeOnReply
	};
	const reopen = (t: Task | undefined) => t && Object.assign(t, was);

	if (p.kind === 'task') {
		// It was only a suggestion for a task: now it is yours.
		task.type = 'own';
		task.proposal = undefined;
		return (t) => void reopen(t);
	}
	if (!person || person.archivedAt) return undefined;
	let undo: (who: Person | undefined) => void;
	if (p.kind === 'note' && p.note) {
		// Newest first, like the notes you add yourself.
		const note = { id: newId(), text: p.note, at: now, by: p.by };
		person.notes.unshift(note);
		undo = (who) => {
			const at = who?.notes.findIndex((n) => n.id === note.id) ?? -1;
			if (at >= 0) who!.notes.splice(at, 1);
		};
	} else if (p.kind === 'tier' && p.tier) {
		const before = person.tier;
		const given = p.tier;
		person.tier = given;
		undo = (who) => {
			if (who && who.tier === given) who.tier = before;
		};
	} else return undefined;
	task.status = 'done';
	task.snoozedUntil = undefined;
	task.wakeOnReply = undefined;
	return (t, who) => {
		undo(who);
		reopen(t);
	};
}

/** Sending a message answers whatever was owed to that person. */
export function closedBySending(tasks: Task[], personId: string): string[] {
	const answered = ['reply', 'follow-up', 'reach-out'];
	return tasks
		.filter(
			(t) => !isClosed(t) && !t.archivedAt && t.personId === personId && answered.includes(t.type)
		)
		.map((t) => t.id);
}

/** Compact age for dense lists: 'now', '5m', '5h', '3d', '4mo'. */
export function ago(at: Date, now: Date): string {
	const minutes = Math.floor((now.getTime() - at.getTime()) / MINUTE);
	if (minutes < 1) return 'now';
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	return days < 60 ? `${days}d` : `${Math.floor(days / 30)}mo`;
}

/** A heading for a day of messages or the date of a note. The year only when it differs. */
export function dayText(at: Date, now: Date): string {
	const day = dayKey(at);
	const today = dayKey(now);
	if (day === today) return 'Today';
	if (day === dayKey(now, -1)) return 'Yesterday';
	const sameYear = day.slice(0, 4) === today.slice(0, 4);
	return (sameYear ? DAY_SAME_YEAR_FMT : DAY_OTHER_YEAR_FMT)().format(at);
}

export const timeText = (at: Date) => TIME_FMT().format(at);

/** When a snoozed task comes back: the day and time within a week, the date beyond it. */
export const wakeText = (at: Date, now = new Date()) =>
	dayKey(at) < dayKey(now, 7) ? WAKE_FMT().format(at) : dayText(at, now);

/** Format a Date for a datetime-local input in the home time zone (YYYY-MM-DDTHH:mm). */
export function toHomeInput(at: Date): string {
	const { year, month, day, hour, minute } = zonedParts(at);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${year}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

/** Quick schedule buttons (+2h, +4h, +8h), labelled with the resulting time. */
export function schedulePresets(now: Date): { hours: number; label: string; value: string }[] {
	return [2, 4, 8].map((hours) => {
		const at = new Date(now.getTime() + hours * HOUR);
		return { hours, label: timeText(at), value: toHomeInput(at) };
	});
}

/** What a date and time box holds, read in the home time zone. */
export function fromHomeInput(value: string): Date | undefined {
	const found = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(value);
	if (!found) return undefined;
	const [year, month, day, hour, minute] = found.slice(1).map(Number);
	const wanted = Date.UTC(year, month - 1, day, hour, minute);
	const offset = (at: number) => {
		const shown = zonedParts(new Date(at));
		return Date.UTC(shown.year, shown.month - 1, shown.day, shown.hour, shown.minute) - at;
	};
	// Twice, so a time next to a clock change uses the offset in force then.
	return new Date(wanted - offset(wanted - offset(wanted)));
}

/** Scheduling this close to now leaves no room to vary the time. */
export const SOONEST = 5 * 60_000;

/**
 * When a scheduled message really goes: 1 to 3 minutes either side of the time you picked, and
 * never on a round minute (:00, :05 and so on), so it does not look scheduled. With that switched
 * off in the settings, exactly the time you picked.
 */
export function sendTime(wanted: Date, random = Math.random()): Date {
	if (!general().scheduleJitter) return wanted;
	const choices: Date[] = [];
	for (let seconds = -180; seconds <= 180; seconds++) {
		if (Math.abs(seconds) < 60) continue;
		const at = new Date(wanted.getTime() + seconds * 1000);
		if (at.getUTCMinutes() % 5) choices.push(at);
	}
	return choices[Math.floor(random * choices.length)];
}

/** 'Today 9:02 AM', 'Tomorrow 9:02 AM', or the date for anything further off. */
export const whenText = (at: Date, now: Date) =>
	`${dayKey(at) === dayKey(now, 1) ? 'Tomorrow' : dayText(at, now)} ${timeText(at)}`;

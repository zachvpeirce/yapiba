import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from './general.ts';
import { DEFAULT_TIERS, findTier } from './tiers.ts';
import {
	ago,
	closedBySending,
	bySnoozeEnd,
	dueState,
	wakeText,
	currentStatus,
	isActive,
	isSnoozed,
	dayKey,
	dueText,
	matches,
	snoozeTime,
	targetOf,
	unarchived,
	urgency,
	dayText,
	timeText,
	callTaken,
	isReaction,
	offersNever,
	awaitsReply,
	applyProposal,
	fromHomeInput,
	schedulePresets,
	toHomeInput
} from './rules.ts';
import type { Person, Task } from './types.ts';

const now = new Date('2026-12-07T17:00:00Z');

beforeAll(() => setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' }));

function task(id: string, extra: Partial<Task> = {}): Task {
	return {
		id,
		type: 'reply',
		personId: 'alex',
		title: id,
		reason: '',
		assignee: 'me',
		priority: 'Medium',
		since: now,
		status: 'todo',
		...extra
	};
}

describe('snoozing', () => {
	it('later is three hours on', () => {
		expect(snoozeTime('later', now).toISOString()).toBe('2026-12-07T20:00:00.000Z');
	});

	it('tomorrow is 8am home time', () => {
		expect(snoozeTime('tomorrow', now).toISOString()).toBe('2026-12-08T13:00:00.000Z');
	});

	it('next week is Monday 8am, across the daylight-saving change', () => {
		const friday = new Date('2027-03-12T20:00:00Z');
		expect(snoozeTime('next-week', friday).toISOString()).toBe('2027-03-15T12:00:00.000Z');
	});
});

describe('active tasks', () => {
	it('leaves out done and snoozed items until the snooze ends', () => {
		const asleep = task('asleep', { snoozedUntil: new Date('2026-12-08T15:00:00Z') });
		expect(isActive(task('done', { status: 'done' }), now)).toBe(false);
		expect(isActive(asleep, now)).toBe(false);
		expect(isActive(asleep, new Date('2026-12-08T16:00:00Z'))).toBe(true);
	});
});

describe('sending', () => {
	it('closes what was owed but keeps the identity check', () => {
		const tasks = [task('reply'), task('who', { type: 'identity' })];
		expect(closedBySending(tasks, 'alex')).toEqual(['reply']);
	});
});

describe('snoozing', () => {
	const tomorrow = new Date('2026-12-08T15:00:00Z');

	it('quiets an open task until its time comes', () => {
		const snoozed = task('a', { snoozedUntil: tomorrow });
		expect([isSnoozed(snoozed, now), isActive(snoozed, now)]).toEqual([true, false]);
		const after = new Date('2026-12-09T00:00:00Z');
		expect([isSnoozed(snoozed, after), isActive(snoozed, after)]).toEqual([false, true]);
	});

	it('never counts a finished task as snoozed', () => {
		expect(isSnoozed(task('a', { status: 'done', snoozedUntil: tomorrow }), now)).toBe(false);
	});

	it('lists the next to come back first', () => {
		const soon = task('soon', { snoozedUntil: tomorrow });
		const far = task('far', { snoozedUntil: new Date('2026-12-20T15:00:00Z') });
		expect([far, soon].sort(bySnoozeEnd).map((t) => t.id)).toEqual(['soon', 'far']);
	});

	it('says the date, not just the weekday, when it is a week or more away', () => {
		expect(wakeText(tomorrow, now)).toMatch(/\d:00/);
		expect(wakeText(new Date('2027-01-15T15:00:00Z'), now)).toMatch(/15/);
		expect(wakeText(new Date('2027-01-15T15:00:00Z'), now)).not.toMatch(/:/);
	});

	it('colours by how close the due date is', () => {
		const at = (offset: number) => dueState(dayKey(now, offset), now);
		expect(dueState(undefined, now)).toBe('none');
		expect([at(-1), at(0), at(2), at(3)]).toEqual(['past', 'soon', 'soon', 'later']);
	});

	it('reads the old Doing status as To do', () => {
		expect(currentStatus('doing')).toBe('todo');
		expect(currentStatus('wont-do')).toBe('wont-do');
	});
});

describe('where a task is acted on', () => {
	it('opens the conversation when there is one', () => {
		expect(targetOf(task('a', { conversationId: 'alex-wa' }))).toEqual({
			view: 'messages',
			personId: 'alex',
			conversationId: 'alex-wa'
		});
	});

	it('opens the profile to check an identity, or when there is no conversation', () => {
		expect(targetOf(task('a', { type: 'identity', conversationId: 'x' }))?.view).toBe('profile');
		expect(targetOf(task('a'))?.view).toBe('profile');
	});

	it('opens a chat that has no contact', () => {
		for (const type of ['reply', 'identity', 'proposal'] as const) {
			expect(
				targetOf(task('a', { type, personId: undefined, conversationId: 'unlinked' }))
			).toEqual({ view: 'messages', personId: undefined, conversationId: 'unlinked' });
		}
	});

	it('has nowhere to go without a person or a chat', () => {
		expect(targetOf(task('a', { personId: undefined }))).toBeUndefined();
	});
});

describe('due dates', () => {
	it('use the home-time-zone day', () => {
		expect(dayKey(new Date('2026-12-08T04:00:00Z'))).toBe('2026-12-07');
		expect(dayKey(now, 25)).toBe('2027-01-01');
	});

	it('are worded without blame', () => {
		expect(dueText('2026-12-07', now)).toBe('Due today');
		expect(dueText('2026-12-08', now)).toBe('Due tomorrow');
		expect(dueText('2026-12-11', now)).toBe('Due Fri, Dec 11');
		expect(dueText('2026-12-04', now)).toBe('Was due Dec 4');
	});

	it('bring what is due to the top, ahead of priority', () => {
		const tasks = [
			task('high', { priority: 'High' }),
			task('due', { priority: 'Low', dueOn: '2026-12-07' }),
			task('later-date', { dueOn: '2026-12-20' }),
			task('sooner-date', { dueOn: '2026-12-10' }),
			task('undated')
		];
		expect(tasks.sort(urgency(now)).map((t) => t.id)).toEqual([
			'due',
			'high',
			'sooner-date',
			'later-date',
			'undated'
		]);
	});
});

describe("won't do", () => {
	const dropped = task('a', { status: 'wont-do' });

	it('is not active and is not completed by sending', () => {
		expect(isActive(dropped, now)).toBe(false);
		expect(closedBySending([dropped], 'alex')).toEqual([]);
	});
});

describe('filtering', () => {
	const high = task('a', { priority: 'High', type: 'own' });

	it('needs both the type and the priority to match', () => {
		expect(matches(high, { type: 'all', priority: 'all', assignee: 'all' })).toBe(true);
		expect(matches(high, { type: 'own', priority: 'High', assignee: 'all' })).toBe(true);
		expect(matches(high, { type: 'reply', priority: 'High', assignee: 'all' })).toBe(false);
		expect(matches(high, { type: 'own', priority: 'Low', assignee: 'all' })).toBe(false);
	});
});

describe('compact ages', () => {
	it('picks a sensible unit', () => {
		const before = (minutes: number) => ago(new Date(now.getTime() - minutes * 60_000), now);
		expect([0, 0.9, 1, 5, 59, 60, 5 * 60, 72 * 60, 24 * 120 * 60].map(before)).toEqual([
			'now',
			'now',
			'1m',
			'5m',
			'59m',
			'1h',
			'5h',
			'3d',
			'4mo'
		]);
	});
});

describe('assignees', () => {
	const mine = task('mine');
	const theirs = task('theirs', { assignee: 'drafting' });

	it('can be filtered', () => {
		const filter = { type: 'all', priority: 'all', assignee: 'drafting' } as const;
		expect([mine, theirs].filter((t) => matches(t, filter))).toEqual([theirs]);
	});
});

describe('archiving', () => {
	const people = [{ id: 'alex' }, { id: 'sam', archivedAt: now }] as Person[];

	it('hides archived tasks and every task about an archived person', () => {
		const tasks = [
			task('kept'),
			task('no-one', { personId: undefined }),
			task('archived', { archivedAt: now }),
			task('about-sam', { personId: 'sam' })
		];
		expect(unarchived(tasks, people).map((t) => t.id)).toEqual(['kept', 'no-one']);
	});

	it('does not close an archived task by sending', () => {
		expect(closedBySending([task('a', { archivedAt: now })], 'alex')).toEqual([]);
	});
});

describe('dates on screen', () => {
	const now = new Date('2026-12-07T18:00:00Z');

	it('uses the home time zone, whatever the device is set to', () => {
		// 3am UTC on the 7th is still the evening of the 6th at home.
		const at = new Date('2026-12-07T03:00:00Z');
		expect(dayText(at, now)).toBe('Yesterday');
		expect(timeText(at)).toMatch(/10:00|22:00/);
	});

	it('names today, and adds the year only when it differs', () => {
		expect(dayText(now, now)).toBe('Today');
		expect(dayText(new Date('2026-11-17T18:00:00Z'), now)).not.toContain('2026');
		expect(dayText(new Date('2025-11-17T18:00:00Z'), now)).toContain('2025');
	});
});

describe('call lines', () => {
	it('knows a call that connected by its length', () => {
		for (const line of [
			'Voice call • 54 secs',
			'Video call • 1 min 5 secs',
			'Voice call • 1 min and 14 secs',
			'Voice call • 12 mins and 1 sec',
			'Call · 2 hrs'
		]) {
			expect(callTaken(line)).toBe(true);
		}
		for (const line of ['Missed voice call', 'Voice call', 'call me in 5 mins', 'Voicemail']) {
			expect(callTaken(line)).toBe(false);
		}
	});
});

describe('reactions', () => {
	const worded = (text: string) => isReaction({ text });

	it('knows one written out as text', () => {
		for (const text of [
			'Reacted 😊 to “See you at six”',
			'Liked “See you\nat six”',
			'Laughed at an image',
			'<p>Loved "that"</p>'
		]) {
			expect(worded(text), text).toBe(true);
		}
		expect(isReaction({ text: '❤️', reaction: true })).toBe(true);
	});

	it('leaves what someone says as a message', () => {
		for (const text of ['Questioned “See you at six”', 'Loved it!', 'I liked “Dune”', '❤️']) {
			expect(worded(text), text).toBe(false);
		}
	});
});

describe('never needs a reply', () => {
	it('still waits when you marked "Needs reply" by hand', () => {
		expect(awaitsReply({ unanswered: true }, true)).toBe(false);
		expect(awaitsReply({ unanswered: true, flagged: true }, true)).toBe(true);
	});

	it('is not offered in the chat for people you are close to or work with', () => {
		for (const tier of ['Inner circle', 'Close', 'Friend', 'Professional'] as const) {
			expect(offersNever(findTier(DEFAULT_TIERS, tier))).toBe(false);
		}
		expect(offersNever(findTier(DEFAULT_TIERS, 'Acquaintance'))).toBe(true);
		expect(offersNever(findTier(DEFAULT_TIERS, 'Dormant'))).toBe(true);
		// A sender with no contact.
		expect(offersNever()).toBe(true);
	});
});

describe('applying an agent proposal', () => {
	const ann = (): Person => ({ id: 'alex', tier: 'Friend', notes: [] }) as unknown as Person;
	const proposed = (proposal: Task['proposal'], extra: Partial<Task> = {}) =>
		task('p', { type: 'proposal', proposal, ...extra });
	let n = 0;
	const id = () => `n${++n}`;
	const note = (text: string) => ({ id: `old-${text}`, text, at: now });

	it('adds a note marked with the agent, and closes the proposal', () => {
		const who = ann();
		const t = proposed({ by: 'Helper', kind: 'note', note: 'Likes climbing' });
		expect(applyProposal(t, who, now, id)).toBeTypeOf('function');
		expect(who.notes).toEqual([
			{ id: expect.any(String), text: 'Likes climbing', at: now, by: 'Helper' }
		]);
		expect(t.status).toBe('done');
	});

	it('changes the tier', () => {
		const who = ann();
		const t = proposed({ by: 'Helper', kind: 'tier', tier: 'Close' });
		expect(applyProposal(t, who, now, id)).toBeTypeOf('function');
		expect(who.tier).toBe('Close');
		expect(t.status).toBe('done');
	});

	it('turns a suggested task into one of yours', () => {
		const t = proposed({ by: 'Helper', kind: 'task' });
		expect(applyProposal(t, undefined, now, id)).toBeTypeOf('function');
		expect(t).toMatchObject({ type: 'own', status: 'todo' });
		expect(t.proposal).toBeUndefined();
	});

	it('does nothing once closed, archived, or aimed at a missing or archived person', () => {
		const note = { by: 'Helper', kind: 'note', note: 'x' } as const;
		const who = ann();
		expect(applyProposal(proposed(note, { status: 'wont-do' }), who, now, id)).toBeUndefined();
		expect(applyProposal(proposed(note, { archivedAt: now }), who, now, id)).toBeUndefined();
		expect(applyProposal(proposed(note), undefined, now, id)).toBeUndefined();
		expect(applyProposal(proposed(note), { ...who, archivedAt: now }, now, id)).toBeUndefined();
		expect(applyProposal(task('plain'), who, now, id)).toBeUndefined();
		expect(who.notes).toEqual([]);
	});

	it('undoing removes only the agent’s note, even after you added one', () => {
		const who = { ...ann(), notes: [note('a'), note('b')] };
		const t = proposed({ by: 'Helper', kind: 'note', note: 'X' });
		const undo = applyProposal(t, who, now, id)!;
		expect(who.notes.map((n) => n.text)).toEqual(['X', 'a', 'b']);
		who.notes.unshift(note('N'));
		undo(t, who);
		expect(who.notes.map((n) => n.text)).toEqual(['N', 'a', 'b']);
		expect(t.status).toBe('todo');
	});

	it('undoing a tier change leaves a tier you changed since', () => {
		const who = ann();
		const t = proposed({ by: 'Helper', kind: 'tier', tier: 'Close' });
		applyProposal(t, who, now, id)!(t, who);
		expect(who.tier).toBe('Friend');

		const again = proposed({ by: 'Helper', kind: 'tier', tier: 'Close' });
		const undo = applyProposal(again, who, now, id)!;
		who.tier = 'Professional';
		undo(again, who);
		expect(who.tier).toBe('Professional');
	});

	it('undoing does not touch the tier when a note was applied', () => {
		const who = ann();
		const t = proposed({ by: 'Helper', kind: 'note', note: 'X' });
		const undo = applyProposal(t, who, now, id)!;
		who.tier = 'Close';
		undo(t, who);
		expect(who.tier).toBe('Close');
	});

	it('undoing puts the proposal back where it was, snooze included', () => {
		const later = new Date(now.getTime() + 86_400_000);
		const who = ann();
		const doing = proposed({ by: 'Helper', kind: 'tier', tier: 'Close' }, { status: 'todo' });
		applyProposal(doing, who, now, id)!(doing, who);
		expect(doing).toMatchObject({ status: 'todo', type: 'proposal' });

		const snoozed = proposed({ by: 'Helper', kind: 'note', note: 'X' }, { snoozedUntil: later });
		const undo = applyProposal(snoozed, who, now, id)!;
		expect(snoozed.snoozedUntil).toBeUndefined();
		undo(snoozed, who);
		expect(snoozed.snoozedUntil).toEqual(later);

		const suggested = proposed({ by: 'Helper', kind: 'task' });
		applyProposal(suggested, undefined, now, id)!(suggested, undefined);
		expect(suggested).toMatchObject({ type: 'proposal', proposal: { kind: 'task' } });
	});

	// A refresh loads fresh copies of every record between Apply and Undo.
	const copy = <T>(x: T): T => structuredClone(x);

	it('undoes a note on copies of the records loaded since', () => {
		const who = { ...ann(), notes: [note('a')] };
		const t = proposed({ by: 'Helper', kind: 'note', note: 'X' });
		const undo = applyProposal(t, who, now, id)!;
		const [t2, who2] = [copy(t), copy(who)];
		expect(who2.notes.map((n) => n.text)).toEqual(['X', 'a']);
		undo(t2, who2);
		expect(who2.notes.map((n) => n.text)).toEqual(['a']);
		expect(t2).toMatchObject({ status: 'todo', type: 'proposal' });
	});

	it('undoes a tier on copies of the records loaded since', () => {
		const who = ann();
		const t = proposed({ by: 'Helper', kind: 'tier', tier: 'Close' }, { status: 'todo' });
		const undo = applyProposal(t, who, now, id)!;
		const [t2, who2] = [copy(t), copy(who)];
		undo(t2, who2);
		expect(who2.tier).toBe('Friend');
		expect(t2.status).toBe('todo');
	});

	it('does nothing, and does not fail, when the records are gone', () => {
		const t = proposed({ by: 'Helper', kind: 'note', note: 'X' });
		const undo = applyProposal(t, ann(), now, id)!;
		expect(() => undo(undefined, undefined)).not.toThrow();
	});
});

describe('schedule presets', () => {
	it('offers +2h, +4h, and +8h in home time and round-trips through fromHomeInput', () => {
		// 8:06 AM EST (UTC-5) on 2026-12-15
		const early = new Date('2026-12-15T13:06:00Z');
		const presets = schedulePresets(early);
		expect(presets.map((p) => p.hours)).toEqual([2, 4, 8]);
		expect(presets.map((p) => p.value)).toEqual([
			'2026-12-15T10:06',
			'2026-12-15T12:06',
			'2026-12-15T16:06'
		]);
		expect(presets[0].label).toMatch(/10:06/);
		expect(presets[1].label).toMatch(/12:06/);
		expect(presets[2].label).toMatch(/4:06|16:06/);
		for (const p of presets) {
			expect(fromHomeInput(p.value)?.getTime()).toBe(early.getTime() + p.hours * 3_600_000);
		}
	});

	it('rolls the date forward cleanly across midnight home time', () => {
		// 10:30 PM EST on 2026-12-15 -> 2026-12-16T03:30:00Z
		const late = new Date('2026-12-16T03:30:00Z');
		expect(toHomeInput(late)).toBe('2026-12-15T22:30');
		expect(schedulePresets(late).map((p) => p.value)).toEqual([
			'2026-12-16T00:30',
			'2026-12-16T02:30',
			'2026-12-16T06:30'
		]);
	});
});

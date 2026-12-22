import { describe, expect, it } from 'vitest';
import { emptyContact, splitName } from './contact.ts';
import { dayKey } from './rules.ts';
import { activeContactTasks, buildInboxTaskSignals, inboxTaskSignal } from './taskSignals.ts';
import type { Person, Task } from './types.ts';

const now = new Date('2026-12-14T18:00:00Z');
const hour = 3_600_000;

const alex: Person = {
	id: 'alex',
	...emptyContact(),
	name: splitName('Alex Rivera'),
	tier: 'Close',
	about: '',
	identities: [],
	notes: []
};

const makeTask = (overrides: Partial<Task> = {}): Task => ({
	id: 't1',
	type: 'own',
	personId: 'alex',
	title: 'Send climbing gear list',
	reason: '',
	assignee: 'me',
	priority: 'Medium',
	since: new Date(now.getTime() - 72 * hour),
	status: 'todo',
	...overrides
});

describe('activeContactTasks', () => {
	it('orders active tasks by urgency and hides archived or snoozed tasks', () => {
		const dueToday = makeTask({ id: 'due', dueOn: dayKey(now) });
		const later = makeTask({ id: 'later', snoozedUntil: new Date(now.getTime() + 6 * hour) });
		const closed = makeTask({ id: 'done', status: 'done' });
		const normal = makeTask({ id: 'normal', priority: 'Low' });
		const result = activeContactTasks([normal, later, closed, dueToday], [alex], 'alex', now);
		expect(result.map((t) => t.id)).toEqual(['due', 'normal']);
	});
});

describe('inboxTaskSignal', () => {
	it('stays quiet for older undated todo tasks and generic reply tasks', () => {
		const oldOwn = makeTask({ since: new Date(now.getTime() - 72 * hour) });
		const recentReply = makeTask({
			id: 'r1',
			type: 'reply',
			since: new Date(now.getTime() - hour)
		});
		expect(inboxTaskSignal([oldOwn], [alex], 'alex', now)).toBeUndefined();
		expect(inboxTaskSignal([recentReply], [alex], 'alex', now)).toBeUndefined();
	});

	it('surfaces past-due and due-today tasks with highest priority', () => {
		const dueToday = makeTask({ id: 'today', dueOn: dayKey(now) });
		const pastDue = makeTask({ id: 'past', dueOn: dayKey(now, -2) });
		expect(inboxTaskSignal([dueToday, pastDue], [alex], 'alex', now)).toEqual({
			task: pastDue,
			kind: 'past-due'
		});
		expect(inboxTaskSignal([dueToday], [alex], 'alex', now)).toEqual({
			task: dueToday,
			kind: 'due-today'
		});
	});

	it('surfaces in-progress tasks and tasks whose status changed recently across reloads', () => {
		const doing = makeTask({ id: 'doing', status: 'doing' });
		expect(inboxTaskSignal([doing], [alex], 'alex', now)).toEqual({
			task: doing,
			kind: 'in-progress'
		});

		const persistedChange = makeTask({
			id: 'moved',
			statusChangedAt: new Date(now.getTime() - 2 * hour)
		});
		expect(inboxTaskSignal([persistedChange], [alex], 'alex', now)).toEqual({
			task: persistedChange,
			kind: 'status-changed'
		});

		const staleChange = makeTask({
			id: 'old-move',
			statusChangedAt: new Date(now.getTime() - 48 * hour)
		});
		expect(inboxTaskSignal([staleChange], [alex], 'alex', now)).toBeUndefined();
	});

	it('pre-indexes signals for multiple contacts identically to single-contact lookups', () => {
		const sam: Person = {
			...alex,
			id: 'sam',
			name: splitName('Sam Okafor')
		};
		const archivedPerson: Person = {
			...alex,
			id: 'old',
			name: splitName('Old Friend'),
			archivedAt: new Date(now.getTime() - hour)
		};
		const tasks = [
			makeTask({ id: 'a-due', personId: 'alex', dueOn: dayKey(now) }),
			makeTask({ id: 's-doing', personId: 'sam', status: 'doing' }),
			makeTask({ id: 'old-due', personId: 'old', dueOn: dayKey(now, -1) })
		];
		const people = [alex, sam, archivedPerson];
		const map = buildInboxTaskSignals(tasks, people, now);
		expect(map.get('alex')).toEqual(inboxTaskSignal(tasks, people, 'alex', now));
		expect(map.get('sam')).toEqual(inboxTaskSignal(tasks, people, 'sam', now));
		expect(map.has('old')).toBe(false);
	});
});

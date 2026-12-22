import { describe, expect, it } from 'vitest';
import { hasPendingKind, pending, type Saved } from './changes.ts';

describe('what needs saving', () => {
	const records = { people: [{ id: 'a', name: 'A' }], tasks: [{ id: 't' }] };

	it('sends new records as version 0', () => {
		expect(pending(records, new Map()).map((c) => [c.key, c.version])).toEqual([
			['person:a', 0],
			['task:t', 0]
		]);
		expect(hasPendingKind('person', records.people, new Map())).toBe(true);
		expect(hasPendingKind('task', records.tasks, new Map())).toBe(true);
	});

	it('sends only what differs, with the version it was based on', () => {
		const saved: Saved = new Map([
			['person:a', { json: '{"id":"a","name":"old"}', version: 3 }],
			['task:t', { json: '{"id":"t"}', version: 1 }]
		]);
		expect(pending(records, saved)).toMatchObject([{ key: 'person:a', version: 3 }]);
		expect(hasPendingKind('person', records.people, saved)).toBe(true);
		expect(hasPendingKind('task', records.tasks, saved)).toBe(false);
	});
});

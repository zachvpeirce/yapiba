import { describe, expect, it } from 'vitest';
import { inboxQuery, NO_FILTER, type InboxFilter } from './inbox.ts';

const ask = (change: Partial<InboxFilter>) =>
	inboxQuery({ ...NO_FILTER, ...change }, ['mine', 'both'], ['both', 'theirs']);

describe('inboxQuery', () => {
	it('asks for one view at a time', () => {
		expect(ask({})).toMatchObject({ unread: false, unanswered: false });
		expect(ask({ view: 'unread' })).toMatchObject({ unread: true, unanswered: false });
		expect(ask({ view: 'unanswered' })).toMatchObject({ unread: false, unanswered: true });
	});

	it('takes in every kind of written message until one is picked', () => {
		expect(ask({ view: 'written' }).written).toEqual(['mine', 'both', 'theirs']);
		expect(ask({ view: 'written', written: 'drafted' })).toMatchObject({ only: ['mine', 'both'] });
		expect(ask({ view: 'written', written: 'suggested' }).only).toEqual(['both', 'theirs']);
		const scheduled = ask({ view: 'written', written: 'scheduled' });
		expect(scheduled.scheduled).toBe(true);
		expect(scheduled.only).toBeUndefined();
		expect(scheduled.written).toBeUndefined();
	});

	it('forgets the kind of written message outside that view', () => {
		expect(ask({ view: 'unread', written: 'scheduled' }).scheduled).toBeUndefined();
	});
});

import { describe, expect, it } from 'vitest';
import {
	DEFAULT_ALERT_PREFS,
	detectNewIncoming,
	formatTabTitle,
	inQuietHours,
	shouldAlert,
	type AlertPrefs
} from './alerts.ts';
import { defaultGeneral, setGeneral } from './general.ts';
import { emptyContact, splitName } from './contact.ts';
import type { InboxRow } from './inbox.ts';
import type { Person } from './types.ts';

const alex: Person = {
	id: 'alex',
	...emptyContact(),
	name: splitName('Alex Rivera'),
	tier: 'Close',
	about: '',
	identities: [],
	notes: []
};

const friend: Person = {
	...alex,
	id: 'priya',
	name: splitName('Priya Shah'),
	tier: 'Friend'
};

const makeRow = (overrides: Partial<InboxRow> = {}): InboxRow => ({
	conversation: {
		id: 'alex-wa',
		channel: 'WhatsApp',
		kind: 'direct',
		participantIds: ['alex'],
		unread: true,
		unanswered: true
	},
	message: {
		senderId: 'alex',
		senderName: 'Alex',
		text: 'Free for dinner?',
		at: new Date('2026-12-14T19:00:00Z')
	},
	dateOnly: false,
	...overrides
});

describe('inQuietHours', () => {
	it('handles overnight quiet hours in the home time zone', () => {
		setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' });
		const prefs = { quietHours: true, quietStart: '22:00', quietEnd: '08:00' };
		// 2026-12-15T03:30:00Z is 22:30 EST
		expect(inQuietHours(prefs, new Date('2026-12-15T03:30:00Z'))).toBe(true);
		// 2026-12-14T12:30:00Z is 07:30 EST
		expect(inQuietHours(prefs, new Date('2026-12-14T12:30:00Z'))).toBe(true);
		// 2026-12-14T17:00:00Z is 12:00 EST
		expect(inQuietHours(prefs, new Date('2026-12-14T17:00:00Z'))).toBe(false);
	});

	it('respects quietHours disabled', () => {
		const prefs = { quietHours: false, quietStart: '22:00', quietEnd: '08:00' };
		expect(inQuietHours(prefs, new Date('2026-12-15T05:30:00Z'))).toBe(true && false);
	});
});

describe('shouldAlert', () => {
	const noon = new Date('2026-12-14T19:00:00Z');
	const prefs: AlertPrefs = { ...DEFAULT_ALERT_PREFS, scope: 'direct' };

	it('alerts for a direct contact when not viewing that conversation', () => {
		expect(shouldAlert(makeRow(), alex, prefs, noon, { hidden: false })).toBe(true);
		expect(
			shouldAlert(makeRow(), alex, prefs, noon, { openConversationId: 'alex-wa', hidden: false })
		).toBe(false);
		expect(
			shouldAlert(makeRow(), alex, prefs, noon, { openConversationId: 'alex-wa', hidden: true })
		).toBe(true);
	});

	it('respects priority, group, unlinked, and quiet contact filters', () => {
		const priorityPrefs: AlertPrefs = { ...prefs, scope: 'priority' };
		const marked = makeRow();
		marked.conversation = { ...marked.conversation, priority: true };
		expect(shouldAlert(marked, alex, priorityPrefs, noon, { hidden: true })).toBe(true);
		expect(shouldAlert(makeRow(), alex, priorityPrefs, noon, { hidden: true })).toBe(false);
		expect(shouldAlert(makeRow(), friend, priorityPrefs, noon, { hidden: true })).toBe(false);
		expect(shouldAlert(makeRow(), undefined, prefs, noon, { hidden: true })).toBe(false);
		expect(
			shouldAlert(
				makeRow({
					conversation: {
						id: 'hike',
						channel: 'WhatsApp',
						kind: 'group',
						participantIds: ['alex']
					}
				}),
				undefined,
				prefs,
				noon,
				{ hidden: true }
			)
		).toBe(false);
		expect(
			shouldAlert(
				makeRow({
					conversation: {
						id: 'hike',
						channel: 'WhatsApp',
						kind: 'group',
						participantIds: ['alex']
					}
				}),
				undefined,
				{ ...prefs, scope: 'all' },
				noon,
				{ hidden: true }
			)
		).toBe(true);
	});
});

describe('detectNewIncoming', () => {
	const startedAt = new Date('2026-12-14T19:05:00Z').getTime();

	it('seeds baseline silently and flags subsequent incoming messages', () => {
		const r1 = makeRow();
		const first = detectNewIncoming([r1], {}, { seeded: false, startedAt });
		expect(first.freshRows).toEqual([]);

		const r2 = makeRow({
			message: { ...r1.message, at: new Date(startedAt + 60_000) }
		});
		const second = detectNewIncoming([r2], first.nextWatermarks, { seeded: true, startedAt });
		expect(second.freshRows).toEqual([r2]);

		const mine = makeRow({
			message: { ...r2.message, senderId: 'me', at: new Date(startedAt + 120_000) }
		});
		const third = detectNewIncoming([mine], second.nextWatermarks, { seeded: true, startedAt });
		expect(third.freshRows).toEqual([]);
	});

	it('flags the first new message in a previously read chat', () => {
		// Seed with no unread chats (every chat was already read).
		const seeded = detectNewIncoming([], {}, { seeded: false, startedAt });
		expect(seeded.freshRows).toEqual([]);

		// A brand-new message arrives in a previously read chat (not in watermarks yet).
		const firstInReadChat = makeRow({
			conversation: {
				id: 'priya-sms',
				channel: 'SMS',
				kind: 'direct',
				participantIds: ['priya'],
				unread: true,
				unanswered: true
			},
			message: {
				senderId: 'priya',
				senderName: 'Priya',
				text: 'Are you around this weekend?',
				at: new Date(startedAt + 15_000)
			}
		});
		const next = detectNewIncoming([firstInReadChat], seeded.nextWatermarks, {
			seeded: true,
			startedAt
		});
		expect(next.freshRows).toEqual([firstInReadChat]);

		// Re-checking the same message does not alert again.
		const repeat = detectNewIncoming([firstInReadChat], next.nextWatermarks, {
			seeded: true,
			startedAt
		});
		expect(repeat.freshRows).toEqual([]);
	});

	it('stays silent when an older thread is manually marked unread', () => {
		const seeded = detectNewIncoming([], {}, { seeded: false, startedAt });
		const oldThread = makeRow({
			message: {
				senderId: 'alex',
				senderName: 'Alex',
				text: 'From yesterday',
				at: new Date(startedAt - 3_600_000)
			}
		});
		const next = detectNewIncoming([oldThread], seeded.nextWatermarks, {
			seeded: true,
			startedAt
		});
		expect(next.freshRows).toEqual([]);
	});

	it('caps retained watermarks to prevent unbounded growth over days', () => {
		const existing: Record<string, number> = {};
		for (let i = 0; i < 250; i++) existing[`chat-${i}`] = startedAt - (250 - i) * 1000;
		const next = detectNewIncoming([], existing, { seeded: true, startedAt });
		expect(Object.keys(next.nextWatermarks).length).toBe(200);
		expect(next.nextWatermarks['chat-249']).toBeDefined();
		expect(next.nextWatermarks['chat-0']).toBeUndefined();
	});
});

describe('formatTabTitle', () => {
	it('adds a dot or count only when enabled and unread > 0', () => {
		expect(formatTabTitle('Messages · Yapiba', 0, { tabTitle: true, tabStyle: 'dot' })).toBe(
			'Messages · Yapiba'
		);
		expect(formatTabTitle('Messages · Yapiba', 3, { tabTitle: true, tabStyle: 'dot' })).toBe(
			'● Messages · Yapiba'
		);
		expect(formatTabTitle('Messages · Yapiba', 3, { tabTitle: true, tabStyle: 'count' })).toBe(
			'(3) Messages · Yapiba'
		);
		expect(formatTabTitle('Messages · Yapiba', 3, { tabTitle: false, tabStyle: 'count' })).toBe(
			'Messages · Yapiba'
		);
	});
});

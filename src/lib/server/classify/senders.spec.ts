import { describe, expect, it } from 'vitest';
import type { Source } from './dataset.ts';
import { groupOf, hits, judged, readable, senderShape } from './senders.ts';

const now = new Date('2026-06-30T18:00:00Z');
const ago = (hours: number) => new Date(+now - hours * 3_600_000);

/** Made-up chats. */
const chat = (id: string, said: [number, 'me' | 'them', string][], more = {}): Source => ({
	id,
	channel: 'Google Voice',
	sender: '+13035550100',
	needsReplyAt: null,
	noReplies: false,
	messages: said.map(([hours, who, text]) => ({ at: ago(hours), fromMe: who === 'me', text })),
	...more
});

describe('what may be read', () => {
	const chats = [
		chat(
			'old',
			[
				[300, 'them', 'EARLIER words'],
				[72, 'them', 'Sale today. Reply STOP to end']
			],
			{ noReplies: true }
		),
		chat(
			'fresh',
			[
				[300, 'them', 'EARLIER words'],
				[2, 'them', 'FRESH words']
			],
			{ noReplies: true }
		),
		chat('unmarked', [[300, 'them', 'PRIVATE words']])
	];

	it('only the newest message of a marked chat over 48 hours old', () => {
		const found = readable(chats, now);
		expect(found.map((f) => f.id)).toEqual(['old']);
		expect(JSON.stringify(found)).not.toMatch(/EARLIER|FRESH|PRIVATE/);
		expect(found[0].sender).toBe('+13035550100');
	});
});

describe('rules', () => {
	it('knows kinds of sender', () => {
		expect(['262966', '+1 (800) 555-0100', '+13035550100', 'Robin'].map(senderShape)).toEqual([
			'short code',
			'toll-free',
			'phone number',
			'name'
		]);
	});

	it('never hides a chat you have written in', () => {
		const said: [number, 'me' | 'them', string][] = [[100, 'them', 'Reply STOP to opt out']];
		expect(hits(chat('a', said), 'says how to opt out')).toBe(true);
		expect(hits(chat('b', [...said, [99, 'me', 'who is this?']]), 'says how to opt out')).toBe(
			false
		);
	});

	it('knows a business writing about your booking, not a person', () => {
		const one = (text: string) => hits(chat('s', [[100, 'them', text]]), 'service wording');
		expect(one('Your Example Bistro reservation is set for 8 PM')).toBe(true);
		expect(one('We received your payment of $5. Thanks')).toBe(true);
		expect(one('Did you make the reservation?')).toBe(false);
		expect(one('When is your flight? I can pick you up')).toBe(false);
	});

	it('ignores a chat holding only lines an app wrote', () => {
		const line = 'Disappearing messages turned off';
		expect(hits(chat('x', [[100, 'them', line]]), 'only app lines')).toBe(true);
		expect(
			hits(
				chat('y', [
					[100, 'them', line],
					[99, 'them', 'hi, it is Robin']
				]),
				'only app lines'
			)
		).toBe(false);
	});

	it('separates what was looked at from what was not', () => {
		expect(groupOf(chat('a', [[24, 'them', 'hi']]), now)).toBe('unmarked, recent');
		expect(groupOf(chat('b', [[24 * 200, 'them', 'hi']]), now)).toBe('unmarked, older');
		expect(judged([chat('c', [[1, 'me', 'hello']])])).toEqual([]);
	});
});

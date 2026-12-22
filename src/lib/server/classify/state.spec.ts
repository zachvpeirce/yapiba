import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { emptyContact, splitName } from '../../contact.ts';
import type { Person } from '../../types.ts';
import { redact } from './redact.ts';
import { bursts, modelState, type Chat, type ChatMessage } from './state.ts';

beforeAll(() => setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' }));

/** Noon in New York on a Monday, plus some hours. */
const at = (hours: number) => new Date(Date.parse('2026-06-01T16:00:00Z') + hours * 3_600_000);
const them = (hours: number, text = 'hello', more: Partial<ChatMessage> = {}): ChatMessage => ({
	at: at(hours),
	fromMe: false,
	text,
	...more
});
const me = (hours: number, text = 'hi', more: Partial<ChatMessage> = {}): ChatMessage => ({
	at: at(hours),
	fromMe: true,
	text,
	...more
});

const person: Person = {
	...emptyContact(),
	id: 'p1',
	name: splitName('Robin Example'),
	phones: [{ value: '(303) 555-0142', e164: '+13035550142' }],
	emails: [{ value: 'robin@example.com' }],
	organizations: [{ name: 'Example Co', title: 'Gardener' }],
	labels: ['Climbing'],
	googleNote: 'Alt number 303.555.0199',
	tier: 'Friend',
	about: 'Met at the climbing wall. Site: robin.example.com',
	identities: [
		{ id: 'i', channel: 'Instagram', handle: 'robin_climbs', preferred: true, confirmed: true }
	],
	notes: [
		{ id: 'n1', text: 'Has a new puppy', at: at(-100) },
		{ id: 'n2', text: 'Said yes to the trip', at: at(50) }
	]
};

describe('bursts', () => {
	it('splits on my reply and on a silence of more than six hours', () => {
		const found = bursts([them(0), them(1), me(2), them(3), them(9), them(16)]);
		expect(found.map((b) => b.messages.length)).toEqual([2, 2, 1]);
		expect(found.map((b) => b.repliedAt)).toEqual([at(2), undefined, undefined]);
	});

	it('gives every waiting burst the reply that ends the wait', () => {
		const found = bursts([them(0), them(10), me(12)]);
		expect(found.map((b) => b.repliedAt)).toEqual([at(12), at(12)]);
	});

	it('counts a call taken and a message elsewhere as a reply', () => {
		expect(bursts([them(0), them(1, 'Voice call • 54 secs')])[0].repliedAt).toEqual(at(1));
		expect(bursts([them(0)], [at(2)])[0].repliedAt).toEqual(at(2));
	});

	it('does not count my reaction', () => {
		expect(bursts([them(0), me(1, '👍', { reaction: true })])[0].repliedAt).toBeUndefined();
	});

	it('knows a burst that is only a missed call or a reaction', () => {
		expect(bursts([them(0, 'Missed voice call')])[0].kind).toBe('call');
		expect(bursts([them(0, '❤️', { reaction: true })])[0].kind).toBe('reaction');
		expect(bursts([them(0, 'Missed voice call'), them(1, 'call me?')])[0].kind).toBe('message');
	});
});

describe('model input', () => {
	const chat: Chat = {
		channel: 'WhatsApp',
		messages: [
			them(-240, 'first'),
			me(-238),
			them(-48, 'unanswered one'),
			them(-1, 'are you free Saturday?', { attachments: [{ type: 'img' }] }),
			them(0, 'text me at 303-555-0142 or robin@example.com'),
			me(5, 'later answer'),
			them(30, 'a later question')
		],
		contact: person
	};

	it('shows nothing from after the decision', () => {
		const state = modelState(chat, at(0))!;
		expect(JSON.stringify(state)).not.toMatch(/later|Said yes/);
		expect(state.message.texts).toEqual([
			'are you free Saturday?',
			expect.stringContaining('text me at')
		]);
		expect(state.message).toMatchObject({
			date: '2026-06-01',
			weekday: 'Monday',
			time: '12:00',
			attachments: ['image']
		});
	});

	it('gives the two messages before and the history as it stood', () => {
		const state = modelState(chat, at(0))!;
		expect(state.before.map((b) => [b.from, b.text])).toEqual([
			['me', 'hi'],
			['them', 'unanswered one']
		]);
		expect(state.history).toEqual({
			everReplied: true,
			earlierBursts: 2,
			answeredShare: 0.5,
			typicalReplySeconds: 7200,
			daysSinceIWrote: 9.9,
			daysStored: 10
		});
	});

	it('removes numbers, addresses of every kind and handles', () => {
		const text = JSON.stringify(modelState(chat, at(0)));
		expect(text).not.toMatch(/555-|555\.|robin@|robin\.example|robin_climbs|3035550142/);
		expect(text).toContain('Robin Example');
		expect(text).toContain('Has a new puppy');
	});

	it('says when they are not a saved contact', () => {
		expect(modelState({ ...chat, contact: undefined }, at(0))!.contact).toBeNull();
	});

	it('has nothing to decide once answered, or for a missed call alone', () => {
		expect(modelState(chat, at(5))).toBeUndefined();
		expect(
			modelState({ channel: 'SMS', messages: [them(0, 'Missed voice call')] }, at(0))
		).toBeUndefined();
	});
});

describe('clean-up', () => {
	it.each([
		['call +1 (303) 555-0142 now', 'call [phone] now'],
		['my number is 3035550142.', 'my number is [phone].'],
		['write a.b+c@mail.example.org', 'write [email]'],
		['see https://example.com/a?id=9 ok', 'see [link] ok'],
		['see example.com/menu', 'see [link]'],
		['we are at 1234 Maple Street, Albany, NY 12207', 'we are at [address]'],
		['come to 42 elm st tonight', 'come to [address] tonight'],
		['it is 1200 S 450 W', 'it is [address]'],
		['PO Box 99', '[address]'],
		['follow @some.one_9', 'follow [handle]'],
		['account 12345678901234567890', 'account [number]'],
		['code 482913', 'code [number]'],
		['room !abcDEF123:beeper.local', 'room [id]']
	])('%s', (before, after) => expect(redact(before)).toBe(after));

	it.each([
		'dinner at 7:30 on 2026-12-08?',
		'it cost $1,250,000',
		'3 more on the way',
		'10 min drive',
		'see you in 2025'
	])('leaves "%s" alone', (text) => expect(redact(text)).toBe(text));
});

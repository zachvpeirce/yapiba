import { emptyContact } from './contact.ts';
import { defaultGeneral, setGeneral } from './general.ts';
import { beforeEach, describe, expect, it } from 'vitest';
import {
	chooseMainNumber,
	birthdayText,
	channelChoices,
	defaultTarget,
	isRealDate,
	mergeMessages,
	nextBirthday,
	timeline,
	trimMessageWindow,
	unseenSends,
	findContacts
} from './people.ts';
import type { Outgoing } from './inbox.ts';
import type { Conversation, Message, Person } from './types.ts';

// Bare numbers below are North American.
beforeEach(() => setGeneral({ ...defaultGeneral(), phoneCountry: 'US' }));

const now = new Date('2026-12-07T17:00:00Z');
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
const talk = (id: string, kind: Conversation['kind'], lastAt: Date, theirAt = lastAt) => ({
	id,
	channel: 'WhatsApp' as const,
	kind,
	participantIds: ['alex'],
	lastAt,
	theirAt
});
const said = (id: string, at: Date): Message => ({
	id,
	conversationId: 'direct',
	senderId: 'alex',
	text: id,
	at
});
const messages = [said('a', ago(30)), said('b', ago(10))];
const hike = talk('hike', 'group', ago(1), ago(20));

describe('group chats in a person’s history', () => {
	it('are one marker each, where someone else last wrote', () => {
		const items = timeline(messages, [hike]);
		expect(items.map((i) => i.kind)).toEqual(['message', 'group', 'message']);
		expect(items[1].at).toEqual(ago(20));
	});

	it('wait until older messages around them are loaded', () => {
		expect(timeline(messages.slice(1), [hike], true).map((i) => i.kind)).toEqual(['message']);
		expect(timeline(messages.slice(1), [hike], false)).toHaveLength(2);
	});
});

describe('adding a part of the history', () => {
	it('keeps one copy of each message, oldest first', () => {
		const changed = { ...messages[1], text: 'edited' };
		const merged = mergeMessages([messages[1]], [messages[0], changed]);
		expect(merged.map((m) => m.text)).toEqual(['a', 'edited']);
	});
});

describe('where a reply goes', () => {
	it('uses the latest direct conversation, never a group', () => {
		const direct = [talk('sms', 'direct', ago(50)), talk('wa', 'direct', ago(5))];
		expect(defaultTarget([hike, ...direct])?.id).toBe('wa');
	});

	it('is nothing when there is no direct conversation', () => {
		expect(defaultTarget([hike])).toBeUndefined();
	});
});

describe('birthdays', () => {
	it('counts days and the age being turned, into next year', () => {
		expect(nextBirthday({ month: 1, day: 2, year: 1990 }, now)).toEqual({
			inDays: 26,
			turns: 37
		});
	});

	it('uses the home-time-zone date, not UTC', () => {
		setGeneral({ ...defaultGeneral(), timeZone: 'America/New_York' });
		const lateEvening = new Date('2026-12-08T04:00:00Z');
		expect(birthdayText({ month: 12, day: 7 }, lateEvening)).toBe('December 7, today');
	});

	it('accepts leap day and rejects dates that do not exist', () => {
		expect(isRealDate(2, 29)).toBe(true);
		expect(isRealDate(2, 30)).toBe(false);
	});
});

describe('channelChoices', () => {
	const sms = (id: string, handle: string, hours: number) => ({
		...talk(id, 'direct', ago(hours)),
		channel: 'SMS' as const,
		handle
	});
	const chats = [sms('work', '+15555550144', 1), sms('cell', '+15555550101', 5)];
	const main = (who?: Parameters<typeof channelChoices>[1]) =>
		channelChoices(chats, who)[0].main.id;

	it('gives one choice per channel, however many numbers', () => {
		const all = [...chats, talk('wa', 'direct', ago(2))];
		expect(channelChoices(all).map((c) => [c.channel, c.chats.length])).toEqual([
			['SMS', 2],
			['WhatsApp', 1]
		]);
	});

	it('takes your number, then Google primary, then the latest used', () => {
		const phones = [{ value: '(555) 555-0101', primary: true }];
		expect(main()).toBe('work');
		expect(main({ phones })).toBe('cell');
		expect(main({ phones, mainNumber: '+1 555 555 0144' })).toBe('work');
		expect(main({ phones: [], mainNumber: '+15555559999' })).toBe('work');
	});

	it('takes the preferred number before Google primary', () => {
		const phones = [{ value: '(555) 555-0101', primary: true }];
		const identities = [
			{ id: 'i', channel: 'SMS' as const, handle: '+15555550144', preferred: true, confirmed: true }
		];
		expect(main({ phones, identities })).toBe('work');
	});

	it('makes one choice of the main number, preferred entry and primary phone', () => {
		const identity = (id: string, handle: string, preferred: boolean) => ({
			id,
			channel: 'SMS' as const,
			handle,
			preferred,
			confirmed: true
		});
		const who = {
			phones: [{ value: '(555) 555-0101', primary: true }, { value: '+15555550144' }],
			identities: [identity('a', '+15555550101', true), identity('b', '+15555550144', false)]
		} as Person;
		chooseMainNumber(who, '+15555550144', 'SMS');
		expect(who.mainNumber).toBe('+15555550144');
		expect(who.phones.map((p) => p.primary)).toEqual([false, true]);
		expect(who.identities.map((i) => i.preferred)).toEqual([false, true]);

		// A number that is not on the contact changes no phone, and a name is not a number.
		chooseMainNumber(who, '+15555550177');
		chooseMainNumber(who, 'alex.r');
		expect(who.mainNumber).toBe('+15555550177');
		expect(who.phones.map((p) => p.primary)).toEqual([false, true]);
	});
});

describe('finding a contact to link', () => {
	const named = (id: string, given: string, family: string, extra: object = {}): Person => ({
		...emptyContact(),
		id,
		name: { given, family },
		tier: 'Friend',
		about: '',
		identities: [],
		notes: [],
		...extra
	});
	const people = [
		named('1', 'Sam', 'Okafor', { phones: [{ value: '+1 555 555 0123' }] }),
		named('2', 'Priya', 'Nair'),
		named('3', 'Sam', 'Archived', { archivedAt: new Date() })
	];
	const ids = (found: string[] | undefined, sender?: string) =>
		findContacts(people, found && new Map(found.map((id, rank) => [id, rank])), sender).map(
			(p) => p.id
		);

	it('offers names like the sender before anything is typed', () => {
		expect(ids(undefined, 'sam_okafor')).toEqual(['1']);
		expect(ids(undefined, 'Someone Else')).toEqual([]);
		expect(ids(undefined)).toEqual([]);
	});

	it('offers what a search found, closest first, never archived people', () => {
		expect(ids(['2'])).toEqual(['2']);
		expect(ids(['2', '1', '3'])).toEqual(['2', '1']);
		expect(ids([], 'sam_okafor')).toEqual([]);
	});
});

describe('reactions in a history', () => {
	const reaction = (id: string, text: string, at: Date): Message => ({
		...said(id, at),
		text,
		reaction: true
	});
	const shown = (list: Message[]) =>
		timeline(list, []).map((i) => (i.kind === 'message' ? i.message.id : ''));

	it('follow the message they quote, in the order made', () => {
		const list = [
			said('See you\nat six', ago(48)),
			said('b', ago(30)),
			reaction('liked', 'Liked “See you at six”', ago(20)),
			reaction('loved', 'Reacted 😊 to "See you…"', ago(10))
		];
		expect(shown(list)).toEqual(['See you\nat six', 'liked', 'loved', 'b']);
		// No new day heading where it was moved to.
		expect(timeline(list, [])[1].at).toEqual(ago(48));
	});

	it('pick the latest earlier message with those words, in the same chat', () => {
		const list = [
			{ ...said('1', ago(50)), text: 'Yes' },
			{ ...said('2', ago(40)), text: 'Yes' },
			{ ...said('3', ago(30)), text: 'Yes', conversationId: 'other' },
			reaction('r', 'Liked “Yes”', ago(20)),
			{ ...said('4', ago(10)), text: 'Yes' }
		];
		expect(shown(list)).toEqual(['1', '2', 'r', '3', '4']);
	});

	it('stay at their own time when the message cannot be told', () => {
		const list = [
			said('a', ago(30)),
			reaction('picture', 'Liked an image', ago(20)),
			reaction('gone', 'Liked “something not loaded”', ago(15)),
			reaction('emoji', '❤️', ago(12)),
			said('b', ago(10))
		];
		expect(shown(list)).toEqual(['a', 'picture', 'gone', 'emoji', 'b']);
	});
});

describe('what you sent that is drawn apart', () => {
	const sent = (id: string, at: Date, messageId?: string): Outgoing => ({
		id,
		conversationId: 'direct',
		text: id,
		at,
		state: 'sent',
		messageId
	});
	// The part of the chat on screen starts 10 hours ago.
	const shown = [said('b', ago(10)), said('c', ago(5))];

	it('keeps one not yet stored, or not yet read back', () => {
		const waiting = [sent('x', ago(1)), sent('y', ago(2), 'not-loaded-yet')];
		expect(unseenSends(waiting, shown)).toEqual(waiting);
	});

	it('drops one already on screen', () => {
		expect(unseenSends([sent('x', ago(5), 'c')], shown)).toEqual([]);
	});

	it('drops one from before what is on screen, which belongs above', () => {
		expect(unseenSends([sent('old', ago(30), 'a')], shown)).toEqual([]);
	});

	it('keeps a send from before what is on screen only while it has no stored copy', () => {
		const lost = sent('old', ago(30));
		expect(unseenSends([lost], shown)).toEqual([lost]);
	});

	it('shows everything stored when nothing is loaded yet', () => {
		const item = sent('x', ago(1), 'a');
		expect(unseenSends([item], [])).toEqual([item]);
	});
});

describe('a send whose stored copy arrives before it is confirmed', () => {
	const sending = (id: string, text: string, at: Date, state: Outgoing['state'] = 'sending') =>
		({ id, conversationId: 'direct', text, at, state }) satisfies Outgoing;
	const mine = (id: string, text: string, at: Date): Message => ({
		...said(id, at),
		senderId: 'me',
		text
	});
	const soon = (ms: number) => new Date(ago(1).getTime() + ms);

	it('is not drawn twice', () => {
		const shown = [mine('9', 'When do you start?', soon(400))];
		expect(unseenSends([sending('a', 'When do you start?', ago(1))], shown)).toEqual([]);
	});

	it('keeps the second of two like messages until it too is stored', () => {
		const both = [sending('a', 'ok', ago(1)), sending('b', 'ok', soon(5000))];
		expect(unseenSends(both, [mine('9', 'ok', soon(400))])).toEqual([both[1]]);
		const stored = [mine('9', 'ok', soon(400)), mine('10', 'ok', soon(5400))];
		expect(unseenSends(both, stored)).toEqual([]);
	});

	it('does not take a message another send is already known to be', () => {
		const known: Outgoing = { ...sending('a', 'ok', ago(1), 'sent'), messageId: '9' };
		const next = sending('b', 'ok', soon(5000));
		expect(unseenSends([known, next], [mine('9', 'ok', soon(400))])).toEqual([next]);
	});

	it('does not take an older message with the same words, or one of theirs', () => {
		const item = sending('a', 'ok', ago(1));
		expect(unseenSends([item], [mine('9', 'ok', ago(2))])).toEqual([item]);
		expect(unseenSends([item], [said('9', soon(400))])).toEqual([item]);
	});

	it('never hides one that failed or may not have gone', () => {
		const shown = [mine('9', 'ok', soon(400))];
		for (const state of ['failed', 'unknown'] as const) {
			const item = sending('a', 'ok', ago(1), state);
			expect(unseenSends([item], shown)).toEqual([item]);
		}
	});
});

describe('trimMessageWindow', () => {
	it('keeps all messages when within limit and preserves older flag', () => {
		const res = trimMessageWindow(messages, false, 10);
		expect(res).toEqual({ messages, older: false });
	});

	it('trims oldest messages beyond limit and marks older as true', () => {
		const many = Array.from({ length: 10 }, (_, i) => said(`m${i}`, ago(20 - i)));
		const res = trimMessageWindow(many, false, 4);
		expect(res.older).toBe(true);
		expect(res.messages.map((m) => m.id)).toEqual(['m6', 'm7', 'm8', 'm9']);
	});
});

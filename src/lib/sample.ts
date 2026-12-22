/** Fake data only. Times are relative to "now" so the screens always look current. */
import { emptyContact, splitName } from './contact.ts';
import { dayKey } from './rules.ts';
import type { Channel, Conversation, Draft, Message, Person, Task } from './types.ts';

const HOUR = 3_600_000;

const phone = (value: string) => ({ value, type: 'mobile', primary: true });

export function sample(now: Date = new Date()) {
	const ago = (days: number, hours = 0) => new Date(now.getTime() - (days * 24 + hours) * HOUR);
	const soon = new Date(now.getTime() + 3 * 24 * HOUR);

	const identity = (
		id: string,
		channel: Channel,
		handle: string,
		preferred = true,
		confirmed = true
	) => ({ id, channel, handle, preferred, confirmed });

	const people: Person[] = [
		{
			id: 'alex',
			...emptyContact(),
			name: splitName('Alex Rivera'),
			phones: [phone('+1 555 555 0101')],
			emails: [{ value: 'alex@example.com', type: 'home', primary: true }],
			organizations: [{ name: 'Example Labs', title: 'Designer' }],
			labels: ['Climbing'],
			tier: 'Close',
			about: 'Climbing gym · Boulder',
			birthday: { month: 3, day: 14, year: 1992 },
			identities: [
				identity('i1', 'WhatsApp', '+1 555 555 0101'),
				identity('i2', 'SMS', '+1 555 555 0101', false)
			],
			notes: [{ id: 'n1', text: 'Training for a trip to Moab in spring.', at: ago(20) }]
		},
		{
			id: 'priya',
			...emptyContact(),
			name: splitName('Priya Shah'),
			labels: ['College'],
			tier: 'Friend',
			about: 'College',
			identities: [identity('i3', 'Instagram', 'test_priya', true, false)],
			notes: []
		},
		{
			id: 'sam',
			...emptyContact(),
			name: splitName('Sam Okafor'),
			phones: [phone('+1 555 555 0103')],
			tier: 'Inner circle',
			about: 'Old roommate',
			birthday: { month: soon.getMonth() + 1, day: soon.getDate() },
			identities: [identity('i4', 'SMS', '+1 555 555 0103')],
			notes: [{ id: 'n2', text: 'Does not eat shellfish.', at: ago(90) }]
		},
		{
			id: 'jordan',
			...emptyContact(),
			name: splitName('Jordan Lee'),
			emails: [{ value: 'jordan@example.com', type: 'work', primary: true }],
			tier: 'Professional',
			about: 'Former teammate',
			identities: [identity('i5', 'Email', 'jordan@example.com')],
			notes: []
		},
		{
			id: 'morgan',
			...emptyContact(),
			name: splitName('Morgan Diaz'),
			phones: [phone('+1 555 555 0106')],
			tier: 'Friend',
			about: 'Neighbor who moved away',
			identities: [identity('i6', 'SMS', '+1 555 555 0106')],
			notes: []
		},
		{
			id: 'casey',
			...emptyContact(),
			name: splitName('Casey Nguyen'),
			tier: 'Acquaintance',
			about: 'Conference',
			doNotContact: true,
			identities: [],
			notes: []
		}
	];

	const direct = (id: string, personId: string, channel: Channel): Conversation => ({
		id,
		channel,
		kind: 'direct',
		participantIds: [personId]
	});

	const conversations: Conversation[] = [
		{ ...direct('alex-wa', 'alex', 'WhatsApp'), unread: true },
		direct('alex-sms', 'alex', 'SMS'),
		direct('priya-ig', 'priya', 'Instagram'),
		{ ...direct('sam-sms', 'sam', 'SMS'), unread: true },
		direct('jordan-email', 'jordan', 'Email'),
		direct('morgan-sms', 'morgan', 'SMS'),
		{
			id: 'hike',
			channel: 'WhatsApp',
			kind: 'group',
			title: 'Weekend hike',
			participantIds: ['alex', 'priya']
		}
	];

	let next = 0;
	const msg = (
		conversationId: string,
		senderId: string,
		text: string,
		at: Date,
		reaction = false
	): Message => ({ id: `m${++next}`, conversationId, senderId, text, at, reaction });

	const messages: Message[] = [
		msg('alex-sms', 'alex', 'Running 10 minutes late to the gym', ago(14)),
		msg('alex-sms', 'me', 'No problem, I will warm up', ago(14, -1)),
		// A closing line. It does not wait only because you have written on WhatsApp since.
		msg('alex-sms', 'alex', 'Sounds good 👍', ago(14, -2)),
		msg('alex-wa', 'alex', 'Hey! How was the trip?', ago(6)),
		{ ...msg('alex-wa', 'me', 'So good. Photos coming soon.', ago(6, -2)), receipt: 'delivered' },
		msg('alex-wa', 'alex', '❤️', ago(6, -3), true),
		{
			...msg(
				'alex-wa',
				'me',
				'Here is the first batch: https://photos.example.com/trip (see also www.example.org/maps.)',
				ago(5)
			),
			receipt: 'read'
		},
		msg('alex-wa', 'alex', 'These are amazing', ago(4)),
		msg('hike', 'priya', 'Who is in for Sunday?', ago(3, 6)),
		msg('hike', 'alex', 'Me!', ago(3, 5)),
		msg('hike', 'me', 'I can drive', ago(3, 4)),
		msg('hike', 'alex', 'Trailhead at 8', ago(3, 3)),
		msg('hike', 'priya', 'I will bring snacks', ago(3, 2)),
		msg('hike', 'alex', 'Loved “Who is in for Sunday?”', ago(3, 1)),
		msg('alex-wa', 'alex', 'Are you free Saturday for a climb?', ago(2)),
		msg('alex-wa', 'alex', 'Thinking around 10am', ago(2, -1)),
		msg('priya-ig', 'priya', 'Saw your story, is that the new place?', ago(10)),
		msg('priya-ig', 'me', 'Yes! You have to visit', ago(9)),
		msg('priya-ig', 'priya', 'I would love that', ago(9, -4)),
		{ ...msg('priya-ig', 'me', 'How does the weekend of the 19th look?', ago(7)), receipt: 'sent' },
		// Some networks send a reaction as words: it is not Priya's answer.
		msg('priya-ig', 'priya', 'Liked “How does the weekend of the 19th look?”', ago(6, 20)),
		msg('jordan-email', 'jordan', 'Good luck with the new project!', ago(120)),
		msg('morgan-sms', 'morgan', 'We finally unpacked the last box', ago(75)),
		msg('sam-sms', 'me', 'Happy early birthday week!', ago(1, 5)),
		msg('sam-sms', 'sam', 'Thank you!! Dinner next week?', ago(0, 5)),
		msg('sam-sms', 'sam', 'Or are you free tonight?', ago(0, 2))
	];

	const drafts: Draft[] = [
		{
			conversationId: 'alex-wa',
			text: 'Saturday works! 10 is great. Same wall as last time?',
			why: 'Answers the Saturday question and keeps the plan moving',
			approved: false
		}
	];

	const task = (
		t: Omit<Task, 'status' | 'since' | 'assignee'> & { since?: Date; assignee?: string }
	): Task => ({
		assignee: 'me',
		status: 'todo',
		since: now,
		...t
	});

	const tasks: Task[] = [
		task({
			id: 't-alex',
			conversationId: 'alex-wa',
			type: 'reply',
			personId: 'alex',
			priority: 'High',
			since: ago(2),
			title: 'Reply to Alex',
			reason: 'Alex asked about climbing on Saturday'
		}),
		task({
			id: 't-sam',
			conversationId: 'sam-sms',
			type: 'reply',
			personId: 'sam',
			priority: 'High',
			since: ago(0, 5),
			title: 'Reply to Sam',
			reason: 'Sam suggested dinner next week'
		}),
		task({
			id: 't-priya',
			dueOn: dayKey(now, 1),
			conversationId: 'priya-ig',
			type: 'follow-up',
			personId: 'priya',
			priority: 'Medium',
			since: ago(2),
			title: 'Follow up with Priya',
			reason: 'You asked about the 19th a week ago',
			opener: 'Hi Priya, circling back in case this got buried.'
		}),
		task({
			id: 't-jordan',
			dueOn: dayKey(now, 4),
			conversationId: 'jordan-email',
			type: 'reach-out',
			personId: 'jordan',
			priority: 'Medium',
			title: 'Say hi to Jordan',
			reason: 'You last talked in August',
			opener: 'Hi Jordan, you came to mind. How have things been?'
		}),
		task({
			id: 't-morgan',
			assignee: 'drafting',
			conversationId: 'morgan-sms',
			type: 'reach-out',
			personId: 'morgan',
			priority: 'Medium',
			title: 'Say hi to Morgan',
			reason: 'You last talked in September',
			opener: 'Hi Morgan, how is the new neighborhood?'
		}),
		task({
			id: 't-who',
			type: 'identity',
			personId: 'priya',
			priority: 'Low',
			title: 'Confirm Priya’s Instagram',
			reason: 'This handle was matched by name only'
		})
	];

	// A reply that quotes what it answers, and a reaction of yours, so both can be seen.
	const batch = messages.find((m) => m.text.startsWith('Here is the first batch'));
	const amazing = messages.find((m) => m.text === 'These are amazing');
	if (batch && amazing) {
		amazing.replyTo = { id: batch.id, mine: true, text: 'Here is the first batch' };
		amazing.reactions = ['❤️'];
	}

	return { people, conversations, messages, drafts, tasks };
}

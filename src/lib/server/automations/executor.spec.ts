import { describe, expect, it } from 'vitest';
import { AUTOMATION_BLUEPRINTS, parseAutomationYaml } from '../../automations/index.ts';
import type { BeeperSender } from '../beeper/send.ts';
import { openDb } from '../db/index.ts';
import { channelIdentity, conversation, message, participant } from '../db/schema.ts';
import { eq } from 'drizzle-orm';
import { priorityRuleYaml } from '../tiers.ts';
import { expireDraftsForConversation, listPendingDrafts } from '../drafts.ts';
import { createProvider } from '../local-agents/providers.ts';
import { createLocalAgent } from '../local-agents/store.ts';
import { messagesAround } from '../messages.ts';
import { outgoing } from '../outbox.ts';
import { ensureUser, load, save } from '../records.ts';
import { dispatchAutomationEventNow } from './events.ts';
import { executeRuleSweep } from './executor.ts';
import { runDuePending } from './pending.ts';
import { createRule, getRun, KEEP_RUN_DAYS, listRuns, pruneOldRuns } from './store.ts';

const OWNER = { id: 'owner-1', name: 'Owner', email: 'owner@example.com' };

async function setup() {
	const db = await openDb({});
	await ensureUser(db, OWNER);
	const makePerson = (id: string, given: string, tier: 'Inner circle' | 'Close' | 'Friend') => ({
		kind: 'person' as const,
		version: 0,
		record: {
			id,
			name: { given, family: 'Tester' },
			phones: [],
			emails: [],
			addresses: [],
			organizations: [],
			urls: [],
			labels: [],
			tier,
			about: '',
			identities: [
				{
					id: `id-${id}`,
					channel: 'WhatsApp',
					handle: `+1555000${id}`,
					preferred: true,
					confirmed: true
				}
			],
			notes: []
		}
	});
	await save(db, OWNER.id, [
		makePerson('p1', 'Alex', 'Inner circle'),
		makePerson('p2', 'Sam', 'Close'),
		makePerson('p3', 'Jordan', 'Friend')
	]);

	// Wire conversations & messages for lastContact + live message tests.
	const addChat = async (cid: string, pid: string, msgAt: Date, fromMe: boolean, text: string) => {
		await db.insert(channelIdentity).values({
			ownerId: OWNER.id,
			id: `ci-${pid}`,
			channel: 'WhatsApp',
			handle: `+1555000${pid}`,
			normalised: `+1555000${pid}`,
			name: pid,
			contactId: pid,
			confirmed: true
		});
		await db.insert(conversation).values({
			ownerId: OWNER.id,
			id: cid,
			accountId: 'acc-1',
			chatId: `chat-${cid}`,
			channel: 'WhatsApp',
			kind: 'direct',
			title: pid,
			lastMessageAt: msgAt,
			lastText: text,
			lastFromMe: fromMe,
			theirLastAt: fromMe ? null : msgAt
		});
		await db.insert(participant).values({
			ownerId: OWNER.id,
			conversationId: cid,
			identityId: `ci-${pid}`
		});
		await db.insert(message).values({
			ownerId: OWNER.id,
			conversationId: cid,
			id: `m-${cid}`,
			senderId: fromMe ? null : `ci-${pid}`,
			fromMe,
			at: msgAt,
			text
		});
	};

	await addChat(
		'c1',
		'p1',
		new Date('2026-12-15T15:00:00Z'),
		false,
		'Urgent: can you call me in 10 mins?'
	);
	await addChat('c2', 'p2', new Date('2026-10-01T15:00:00Z'), true, 'Great catching up!');
	await addChat('c3', 'p3', new Date('2026-09-01T15:00:00Z'), true, 'See you soon!');
	return db;
}

describe('automation executor', () => {
	it('runs a multi-step decision + branch + local drafter pipeline on message.received and saves a draft', async () => {
		const db = await setup();
		const deciderProvider = await createProvider(db, OWNER.id, {
			name: 'Lemonade',
			kind: 'systemone-decision',
			baseUrl: 'http://10.0.0.2:8080',
			defaultModel: 'Kev-4B-decider'
		});
		const chatProvider = await createProvider(db, OWNER.id, {
			name: 'Local LLM',
			kind: 'openai-chat',
			baseUrl: 'http://127.0.0.1:11434/v1',
			defaultModel: 'qwen2.5:14b'
		});
		await createLocalAgent(db, OWNER.id, {
			name: 'Reply Decider',
			slug: 'reply-decider',
			kind: 'decision',
			providerId: deciderProvider.id,
			scopes: ['people:read', 'messages:read'],
			decisionPreset: 'reply_triage'
		});
		await createLocalAgent(db, OWNER.id, {
			name: 'Warm Drafter',
			slug: 'warm-drafter',
			kind: 'prompt',
			providerId: chatProvider.id,
			scopes: ['people:read', 'messages:read'],
			systemPrompt: 'Draft brief warm replies.',
			userPromptTemplate: 'Reply to {{person.firstName}}:\n{{augmented.messages}}',
			outputMode: 'json',
			outputSchema: [{ name: 'text', type: 'string' }]
		});

		const pipelineBlueprint = AUTOMATION_BLUEPRINTS.find((b) => b.id === 'ai-triage-and-draft')!;
		const rule = await createRule(db, OWNER.id, { yaml: pipelineBlueprint.yaml, enabled: true });

		const mockFetch: typeof fetch = async (url) => {
			if (String(url).includes('/v1/systemone')) {
				return new Response(
					JSON.stringify({
						answers: {
							needs_reply: { noul: 0.91 },
							how_soon: { probabilities: { now: 0.8, day: 0.15, week: 0.05 } }
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(
				JSON.stringify({
					id: 'cmpl-1',
					object: 'chat.completion',
					created: 1700000000,
					model: 'qwen2.5:14b',
					choices: [
						{
							index: 0,
							finish_reason: 'stop',
							message: {
								role: 'assistant',
								content: JSON.stringify({ text: 'Calling you right now!' })
							}
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		};

		const ev = {
			kind: 'message.received' as const,
			ownerId: OWNER.id,
			conversationId: 'c1',
			message: {
				id: 'm-c1',
				at: new Date('2026-12-15T15:00:00Z'),
				fromMe: false,
				reaction: false,
				channel: 'WhatsApp',
				hasAttachments: false
			}
		};

		await dispatchAutomationEventNow(db, ev, mockFetch);
		// The blueprint waits for the chat to settle; this message is long past that.
		await runDuePending(db, { fetchImpl: mockFetch });
		// Re-dispatching the exact same message must deduplicate task & draft.
		await dispatchAutomationEventNow(db, ev, mockFetch);
		await runDuePending(db, { fetchImpl: mockFetch });

		const { tasks } = await load(db, OWNER.id);
		expect(tasks).toHaveLength(1);
		expect(tasks[0].priority).toBe('High');
		expect(tasks[0].source).toBe('rule');
		expect(tasks[0].title).toBe('Reply to Alex');

		const drafts = await listPendingDrafts(db, OWNER.id);
		expect(drafts).toHaveLength(1);
		expect(drafts[0].text).toBe('Calling you right now!');

		const runs = await listRuns(db, OWNER.id, rule.id);
		expect(runs.length).toBeGreaterThanOrEqual(1);
		expect(runs[0].stepsTrace.some((s) => s.action === 'decision.ask')).toBe(true);
		expect(runs[0].stepsTrace.some((s) => s.action === 'branch')).toBe(true);
		expect(runs[0].stepsTrace.some((s) => s.action === 'draft.save')).toBe(true);

		// Auto-expiry clears pending drafts when user replies or newer message arrives.
		const expired = await expireDraftsForConversation(db, OWNER.id, 'c1');
		expect(expired).toBe(1);
		expect(await listPendingDrafts(db, OWNER.id)).toHaveLength(0);
	});

	it('marks a message priority for the tiers a rule names, and again for a newer one', async () => {
		const db = await setup();
		await createRule(db, OWNER.id, {
			yaml: priorityRuleYaml(['Inner circle', 'Close']),
			enabled: true
		});
		// c1 is Alex (Inner circle), c3 is Jordan (Friend).
		const event = (conversationId: string, at: Date) => ({
			kind: 'message.received' as const,
			ownerId: OWNER.id,
			conversationId,
			message: {
				id: `m-${conversationId}`,
				at,
				fromMe: false,
				reaction: false,
				channel: 'WhatsApp',
				hasAttachments: false
			}
		});
		const priorityOf = async (id: string) =>
			(await db.select().from(conversation).where(eq(conversation.id, id)))[0].priorityAt;
		await dispatchAutomationEventNow(db, event('c1', new Date('2026-12-15T15:00:00Z')));
		await dispatchAutomationEventNow(db, event('c3', new Date('2026-09-01T15:00:00Z')));
		expect(await priorityOf('c1')).toEqual(new Date('2026-12-15T15:00:00Z'));
		expect(await priorityOf('c3')).toBeNull();
		// A newer message in the chat is not priority until the rule has run for it.
		await db
			.update(conversation)
			.set({ lastMessageAt: new Date('2026-12-16T09:00:00Z') })
			.where(eq(conversation.id, 'c1'));
		expect(await priorityOf('c1')).toEqual(new Date('2026-12-15T15:00:00Z'));
		await dispatchAutomationEventNow(db, event('c1', new Date('2026-12-16T09:00:00Z')));
		expect(await priorityOf('c1')).toEqual(new Date('2026-12-16T09:00:00Z'));
	});

	it('enforces per-day cap and dry-run isolation on quiet-contact sweeps', async () => {
		const db = await setup();
		const yaml = `
name: Limited reach-out
on:
  kind: contact.quiet
  byTier:
    Inner circle: 14
    Close: 30
    Friend: 60
limits:
  perDay: 1
  dedupe: per-person-per-month
steps:
  - action: task.create
    taskType: reach-out
    priority: Medium
    title: "Say hi to {{person.firstName}}"
`;
		const rule = await createRule(db, OWNER.id, { yaml, enabled: true });
		const parsed = parseAutomationYaml(yaml);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const now = new Date('2026-12-15T15:00:00Z');
		// Dry-run matches both p2 and p3 (1 allowed, 1 capped) and mutates NOTHING.
		const dry = await executeRuleSweep(db, OWNER.id, rule.id, parsed.config, { dryRun: true, now });
		expect(dry.length).toBe(2);
		expect(dry[0].status).toBe('ok');
		expect(dry[1].status).toBe('capped');
		expect((await load(db, OWNER.id)).tasks).toHaveLength(0);

		// Live run creates only 1 task (closest tier: Close > Friend).
		const live = await executeRuleSweep(db, OWNER.id, rule.id, parsed.config, {
			dryRun: false,
			now
		});
		expect(live.filter((r) => r.status === 'ok')).toHaveLength(1);
		expect(live.filter((r) => r.status === 'capped')).toHaveLength(1);
		const { tasks } = await load(db, OWNER.id);
		expect(tasks).toHaveLength(1);
		expect(tasks[0].title).toBe('Say hi to Sam');
	});

	it('adds one birthday task when the week before it crosses into the birthday month', async () => {
		const db = await setup();
		const { people, versions } = await load(db, OWNER.id);
		const alex = people.find((p) => p.id === 'p1')!;
		await save(db, OWNER.id, [
			{
				kind: 'person',
				version: versions['person:p1'],
				record: { ...alex, birthday: { month: 2, day: 2 } }
			}
		]);
		const { yaml } = AUTOMATION_BLUEPRINTS.find((b) => b.id === 'birthday-heads-up')!;
		const parsed = parseAutomationYaml(yaml);
		if (!parsed.ok) throw new Error('blueprint does not parse');
		const rule = await createRule(db, OWNER.id, { yaml });
		const sweep = (day: string) =>
			executeRuleSweep(db, OWNER.id, rule.id, parsed.config, {
				now: new Date(`${day}T15:00:00Z`)
			});
		const wishes = async () =>
			(await load(db, OWNER.id)).tasks.filter((t) => t.title === 'Wish Alex happy birthday');

		await sweep('2027-01-27');
		await sweep('2027-02-01');
		await sweep('2027-02-02');
		expect(await wishes()).toHaveLength(1);

		// The next year's birthday still gets its own.
		await sweep('2028-01-27');
		expect(await wishes()).toHaveLength(2);
	});

	it('executes message.send, message.schedule, message.react, person.update, person.note, and task.update with dry-run isolation and deduplication', async () => {
		const db = await setup();
		const yaml = `
name: Direct actions pipeline
on:
  kind: message.received
limits:
  dedupe: per-conversation-message
steps:
  - action: person.update
    addLabels: [replied-by-rule]
    about: "Auto-triaged"
  - action: person.note
    text: "Handled message {{message.id}}"
  - action: task.create
    taskType: reply
    title: "Follow up with {{person.firstName}}"
  - action: task.update
    priority: High
  - action: message.react
    reaction: "👍"
  - action: message.send
    text: "Hey {{person.firstName}}, got it — calling shortly!"
    replyToLatest: true
  - action: message.schedule
    text: "Checking back in, {{person.firstName}}!"
    inMinutes: 30
`;
		const rule = await createRule(db, OWNER.id, { yaml, enabled: true });
		const parsed = parseAutomationYaml(yaml);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;

		const sentCalls: { chatId: string; text: string; replyToId?: string }[] = [];
		const reactCalls: { chatId: string; messageId: string; key: string }[] = [];
		const fakeBeeper: BeeperSender = {
			async send(chatId, text, _file, replyToId) {
				sentCalls.push({ chatId, text, replyToId });
				return { state: 'sent', chatId, pendingId: 'p-auto-1', messageId: 'm-auto-1' };
			},
			async upload() {
				return 'up-1';
			},
			async check() {
				return { state: 'sent', messageId: 'm-auto-1' };
			},
			async react(chatId, messageId, key) {
				reactCalls.push({ chatId, messageId, key });
			}
		};

		// 1. Dry-run sweep on a quiet contact rule with message.send never calls Beeper or writes outbox.
		const drySendYaml = `
name: Dry-run quiet send
on:
  kind: contact.quiet
  days: 30
steps:
  - action: message.send
    text: "Hi {{person.firstName}}!"
`;
		const dryParsed = parseAutomationYaml(drySendYaml);
		expect(dryParsed.ok).toBe(true);
		if (dryParsed.ok) {
			const dryRes = await executeRuleSweep(db, OWNER.id, 'dry-rule', dryParsed.config, {
				dryRun: true,
				beeperSender: fakeBeeper,
				now: new Date('2026-12-15T15:00:00Z')
			});
			expect(dryRes.length).toBeGreaterThan(0);
			expect(dryRes[0].previews[0]).toContain('Send message on WhatsApp');
			expect(sentCalls).toHaveLength(0);
		}

		// 2. Live event execution runs all direct actions and deduplicates on repeat event.
		const ev = {
			kind: 'message.received' as const,
			ownerId: OWNER.id,
			conversationId: 'c1',
			message: {
				id: 'm-c1',
				at: new Date('2026-12-15T15:00:00Z'),
				fromMe: false,
				reaction: false,
				channel: 'WhatsApp',
				hasAttachments: false
			}
		};
		await dispatchAutomationEventNow(db, ev, undefined, fakeBeeper);
		// Re-running on the same message must NOT send a second message or add a duplicate note.
		await dispatchAutomationEventNow(db, ev, undefined, fakeBeeper);

		expect(sentCalls).toHaveLength(1);
		expect(sentCalls[0]).toEqual({
			chatId: 'chat-c1',
			text: 'Hey Alex, got it — calling shortly!',
			replyToId: 'm-c1'
		});
		expect(reactCalls).toHaveLength(1);
		expect(reactCalls[0].key).toBe('👍');

		const out = await outgoing(db, OWNER.id, ['c1']);
		expect(out.map((o) => o.state).sort()).toEqual(['scheduled', 'sent']);

		const after = await load(db, OWNER.id);
		const alex = after.people.find((p) => p.id === 'p1')!;
		expect(alex.labels).toContain('replied-by-rule');
		expect(alex.about).toBe('Auto-triaged');
		expect(alex.notes).toHaveLength(1);
		expect(alex.notes[0].text).toBe('Handled message m-c1');

		expect(after.tasks).toHaveLength(1);
		expect(after.tasks[0].priority).toBe('High');

		const runs = await listRuns(db, OWNER.id, rule.id);
		expect(runs.length).toBeGreaterThanOrEqual(1);
	});
});

describe('a chat with no contact', () => {
	it('keeps the chat on the tasks and proposals a rule makes from it', async () => {
		const db = await setup();
		await db.insert(conversation).values({
			ownerId: OWNER.id,
			id: 'stranger',
			accountId: 'acc-1',
			chatId: 'chat-stranger',
			channel: 'WhatsApp',
			kind: 'direct',
			title: 'Unknown sender',
			lastMessageAt: new Date('2026-12-20T15:00:00Z'),
			lastText: 'Is the flat still free?',
			lastFromMe: false
		});
		const rule = await createRule(db, OWNER.id, {
			yaml: `name: Enquiries
on:
  kind: schedule.cron
  cron: '0 9 * * *'
  forEach: conversations
when:
  expr: 'conversation.id == "stranger"'
steps:
  - action: task.create
    taskType: reply
    title: 'Answer the enquiry'
    reason: 'A question about the flat'
  - action: proposal.create
    kind: task
    title: 'Book a viewing'
    reason: 'They may want to see it'
`
		});
		const parsed = parseAutomationYaml(rule.yaml);
		if (!parsed.ok) throw new Error(parsed.error);
		await executeRuleSweep(db, OWNER.id, rule.id, parsed.config);

		const { tasks } = await load(db, OWNER.id);
		expect(tasks).toHaveLength(2);
		for (const t of tasks) {
			expect(t.conversationId).toBe('stranger');
			expect(t.personId).toBeUndefined();
		}

		// The run says what it made, and each item points back to it.
		const [run] = await listRuns(db, OWNER.id, rule.id);
		expect(run.reason).toContain('Scheduled sweep');
		const made = run.stepsTrace.flatMap((s) => s.outcomes ?? []);
		expect(made.map((o) => [o.kind, o.what])).toEqual([
			['task', 'created'],
			['proposal', 'created']
		]);
		expect(made.map((o) => o.taskId).sort()).toEqual(tasks.map((t) => t.id).sort());
		for (const t of tasks) {
			expect(t.origin).toMatchObject({ ruleName: 'Enquiries', runId: run.id });
		}

		// A pruned run leaves the item with its rule's name.
		await pruneOldRuns(db, new Date(Date.now() + (KEEP_RUN_DAYS + 1) * 86_400_000));
		expect(await getRun(db, OWNER.id, rule.id, run.id)).toBeNull();
		const after = await load(db, OWNER.id);
		expect(after.tasks[0].origin).toMatchObject({ ruleName: 'Enquiries', runId: run.id });
	});
});

describe('a trigger message that is not stored', () => {
	it.each([
		['stored', 'm-c1', ['m-c1']],
		['not stored', 'pending-123', undefined]
	])('is a source only when %s', async (_what, id, expected) => {
		const db = await setup();
		await createRule(db, OWNER.id, {
			enabled: true,
			yaml: `name: Follow ups
on:
  kind: message.sent
steps:
  - action: task.create
    taskType: follow-up
    title: 'Follow up'
    reason: 'You wrote'
`
		});
		await dispatchAutomationEventNow(db, {
			kind: 'message.sent',
			ownerId: OWNER.id,
			conversationId: 'c1',
			message: {
				id,
				at: new Date('2026-12-15T15:00:00Z'),
				fromMe: true,
				reaction: false,
				channel: 'WhatsApp',
				hasAttachments: false
			}
		});
		const { tasks } = await load(db, OWNER.id);
		expect(tasks[0].origin?.messageIds).toEqual(expected);
	});
});

describe('where a model-worded task came from', () => {
	/** Runs the rule with an agent that answers `answer`, on a chat of three messages. */
	async function taskFrom(answer: Record<string, unknown>) {
		const db = await setup();
		await db.insert(message).values(
			[1, 2].map((n) => ({
				ownerId: OWNER.id,
				conversationId: 'c1',
				id: `later-${n}`,
				fromMe: false,
				at: new Date(Date.parse('2026-12-15T15:00:00Z') + n * 60_000),
				text: `Later line ${n}`
			}))
		);
		const provider = await createProvider(db, OWNER.id, {
			name: 'Local LLM',
			kind: 'openai-chat',
			baseUrl: 'http://127.0.0.1:11434/v1',
			defaultModel: 'm'
		});
		await createLocalAgent(db, OWNER.id, {
			name: 'Writer',
			slug: 'writer',
			kind: 'prompt',
			providerId: provider.id,
			scopes: ['people:read', 'messages:read'],
			userPromptTemplate: '{{augmented.messages}}',
			outputMode: 'json',
			outputSchema: [
				{ name: 'title', type: 'string' },
				{ name: 'source', type: 'number' }
			]
		});
		const rule = await createRule(db, OWNER.id, {
			yaml: `name: Promises
on:
  kind: schedule.cron
  cron: '0 9 * * *'
  forEach: conversations
when:
  expr: 'conversation.id == "c1"'
steps:
  - id: write
    action: agent.run
    agent: writer
  - action: task.create
    taskType: own
    title: '{{steps.write.title}}'
    reason: 'You were asked'
`
		});
		const parsed = parseAutomationYaml(rule.yaml);
		if (!parsed.ok) throw new Error(parsed.error);
		const fetchImpl: typeof fetch = async () =>
			Response.json({
				id: 'x',
				object: 'chat.completion',
				created: 0,
				model: 'm',
				choices: [
					{
						index: 0,
						finish_reason: 'stop',
						message: { role: 'assistant', content: JSON.stringify(answer) }
					}
				]
			});
		await executeRuleSweep(db, OWNER.id, rule.id, parsed.config, { fetchImpl });
		const { tasks } = await load(db, OWNER.id);
		return { db, rule, task: tasks[0] };
	}

	it('keeps the message the agent named, and the ids it read but no words', async () => {
		const { db, rule, task } = await taskFrom({ title: 'Call Alex', source: 2 });
		expect(task.origin?.messageIds).toEqual(['later-1']);
		const [run] = await listRuns(db, OWNER.id, rule.id);
		const read = run.stepsTrace[0].read!;
		expect(read.messages.map((m) => m.id)).toEqual(['m-c1', 'later-1', 'later-2']);
		expect(JSON.stringify(run.stepsTrace)).not.toContain('Later line');
	});

	it.each([
		['a line it was not given', { title: 'Call Alex', source: 9 }],
		['words instead of a number', { title: 'Call Alex', source: 'the urgent one' }],
		['nothing', { title: 'Call Alex' }]
	])('has no quote when the agent names %s', async (_what, answer) => {
		const { task } = await taskFrom(answer);
		expect(task.title).toBe('Call Alex');
		expect(task.origin?.messageIds).toBeUndefined();
	});

	it('shows the chat as it was then, and says when the source has gone', async () => {
		const { db, task } = await taskFrom({ title: 'Call Alex', source: 1 });
		const from = {
			conversationId: 'c1',
			ids: task.origin!.messageIds!,
			until: new Date('2026-12-15T15:01:30Z')
		};
		const then = await messagesAround(db, OWNER.id, from);
		expect(then.messages.map((m) => m.id)).toEqual(['m-c1', 'later-1']);
		expect(then.missing).toBe(false);

		await db.delete(message).where(eq(message.id, 'm-c1'));
		expect((await messagesAround(db, OWNER.id, from)).missing).toBe(true);
		const older = await messagesAround(db, OWNER.id, { ...from, ids: [] });
		expect(older.messages.map((m) => m.id)).toEqual(['later-1']);
	});
});

describe('snoozed tasks and rules', () => {
	const expire = `name: Expire
on:
  kind: task.expired
  days: 14
  sources: [rule]
  types: [follow-up]
steps:
  - action: task.close
    status: wont-do
`;

	it('leaves a snoozed task alone, and counts its days from when it comes back', async () => {
		const db = await setup();
		const now = new Date('2026-12-08T18:00:00Z');
		const days = (n: number) => new Date(now.getTime() + n * 86_400_000);
		const record = (id: string, snoozedUntil?: Date) => ({
			kind: 'task' as const,
			version: 0,
			record: {
				id,
				type: 'follow-up' as const,
				personId: 'p1',
				title: id,
				reason: '',
				source: 'rule' as const,
				assignee: 'me',
				priority: 'Medium' as const,
				since: days(-30),
				status: 'todo' as const,
				snoozedUntil
			}
		});
		await save(db, OWNER.id, [
			record('asleep', days(3)),
			record('just-woke', days(-2)),
			record('stale')
		]);
		const parsed = parseAutomationYaml(expire);
		if (!parsed.ok) throw new Error(parsed.error);
		const rule = await createRule(db, OWNER.id, { yaml: expire, enabled: true });
		await executeRuleSweep(db, OWNER.id, rule.id, parsed.config, { now });
		const closed = (await load(db, OWNER.id)).tasks.filter((t) => t.status === 'wont-do');
		expect(closed.map((t) => t.id)).toEqual(['stale']);
	});

	it('accepts any length of snooze, but asks for one', () => {
		const yaml = (step: string) => `name: S
on:
  kind: task.created
steps:
  - action: task.snooze
${step}`;
		expect(parseAutomationYaml(yaml('    days: 10\n')).ok).toBe(true);
		expect(parseAutomationYaml(yaml('    untilReply: true\n')).ok).toBe(true);
		expect(parseAutomationYaml(yaml('')).ok).toBe(false);
	});
});

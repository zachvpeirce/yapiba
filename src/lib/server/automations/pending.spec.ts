import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAutomationYaml } from '../../automations/index.ts';
import { openDb, type Db } from '../db/index.ts';
import { automationPending, conversation, message, outbox } from '../db/schema.ts';
import { listPendingDrafts, saveDraft } from '../drafts.ts';
import { createProvider } from '../local-agents/providers.ts';
import { createLocalAgent } from '../local-agents/store.ts';
import { ensureUser } from '../records.ts';
import { dispatchAutomationEventNow } from './events.ts';
import { runDuePending } from './pending.ts';
import { createRule, listRuns } from './store.ts';

const ME = 'owner-1';
const CHAT = 'c1';
const START = Date.parse('2026-12-15T12:00:00Z');
const at = (minutes: number) => new Date(START + minutes * 60_000);

const RULE = `name: Draft a reply
on:
  kind: message.received
  settle: 5m
  maxWait: 15m
steps:
  - action: draft.save
    text: "Answering {{message.id}}"
`;

async function setup(yaml = RULE, dir?: string) {
	const db = await openDb({ dir });
	await ensureUser(db, { id: ME, name: 'Owner', email: 'owner@example.com' });
	await db.insert(conversation).values({
		ownerId: ME,
		id: CHAT,
		accountId: 'acc',
		chatId: 'chat',
		channel: 'WhatsApp',
		kind: 'direct',
		title: 'Alex'
	});
	const rule = await createRule(db, ME, { yaml, enabled: true });
	return { db, rule };
}

async function store(db: Db, id: string, when: Date, fromMe = false) {
	await db
		.insert(message)
		.values({ ownerId: ME, conversationId: CHAT, id, fromMe, at: when, text: `Words of ${id}` });
	await db
		.update(conversation)
		.set({ lastMessageAt: when, lastFromMe: fromMe, lastText: `Words of ${id}` })
		.where(eq(conversation.id, CHAT));
}

const hear = (db: Db, id: string, when: Date, fetchImpl?: typeof fetch) =>
	dispatchAutomationEventNow(
		db,
		{
			kind: 'message.received',
			ownerId: ME,
			conversationId: CHAT,
			message: {
				id,
				at: when,
				fromMe: false,
				reaction: false,
				channel: 'WhatsApp',
				hasAttachments: false
			}
		},
		fetchImpl
	);

/** As ingest does: stored first, then announced. */
async function arrive(db: Db, id: string, when: Date) {
	await store(db, id, when);
	await hear(db, id, when);
}

const drafts = async (db: Db) => (await listPendingDrafts(db, ME)).map((d) => d.text);
const waiting = (db: Db) => db.select().from(automationPending);

describe('a rule that waits for the chat to settle', () => {
	const dirs: string[] = [];
	afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

	it('makes one run and one draft of a burst, about the newest message', async () => {
		const { db, rule } = await setup();
		for (const [id, m] of [
			['m1', 0],
			['m2', 0.1],
			['m3', 0.2]
		] as const) {
			await store(db, id, at(m));
		}
		// Ingest reads a chat newest first.
		for (const [id, m] of [
			['m3', 0.2],
			['m2', 0.1],
			['m1', 0]
		] as const) {
			await hear(db, id, at(m));
		}
		await runDuePending(db, { now: at(5) });
		expect(await drafts(db)).toEqual([]);

		await runDuePending(db, { now: at(5.3) });
		await runDuePending(db, { now: at(60) });
		expect(await drafts(db)).toEqual(['Answering m3']);
		expect(await listRuns(db, ME, rule.id)).toHaveLength(1);
		expect(await waiting(db)).toEqual([]);
	});

	it('makes no draft when you reply first', async () => {
		const { db, rule } = await setup();
		await arrive(db, 'm1', at(0));
		await store(db, 'mine', at(3), true);
		await runDuePending(db, { now: at(6) });
		expect(await drafts(db)).toEqual([]);
		expect(await listRuns(db, ME, rule.id)).toHaveLength(0);
		expect(await waiting(db)).toEqual([]);
	});

	it('counts a send that has not been read back as your reply', async () => {
		const { db } = await setup();
		await arrive(db, 'm1', at(0));
		await db.insert(outbox).values({
			ownerId: ME,
			id: 'o1',
			conversationId: CHAT,
			text: 'On my way',
			state: 'sent',
			createdAt: at(2)
		});
		await runDuePending(db, { now: at(6) });
		expect(await drafts(db)).toEqual([]);
	});

	it('runs by maxWait while they keep writing', async () => {
		const { db } = await setup();
		for (const m of [0, 4, 8, 12]) await arrive(db, `m${m}`, at(m));
		await runDuePending(db, { now: at(14.9) });
		expect(await drafts(db)).toEqual([]);
		await runDuePending(db, { now: at(15) });
		expect(await drafts(db)).toEqual(['Answering m12']);
	});

	it('starts maxWait again after you answer', async () => {
		const { db } = await setup();
		await arrive(db, 'm1', at(0));
		await store(db, 'mine', at(2), true);
		await arrive(db, 'm2', at(14));
		await runDuePending(db, { now: at(16) });
		expect(await drafts(db)).toEqual([]);
		await runDuePending(db, { now: at(19) });
		expect(await drafts(db)).toEqual(['Answering m2']);
	});

	it('keeps what is waiting over a restart', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'yap-pending-'));
		dirs.push(dir);
		const { db } = await setup(RULE, dir);
		await arrive(db, 'm1', at(0));
		await (db as unknown as { $client: { close(): Promise<void> } }).$client.close();

		const again = await openDb({ dir });
		await runDuePending(again, { now: at(6) });
		expect(await drafts(again)).toEqual(['Answering m1']);
	});

	it('gives the agent every message, and saves nothing if another arrives while it thinks', async () => {
		const yaml = `name: Draft with a model
on:
  kind: message.received
  settle: 5m
steps:
  - id: draft
    action: agent.run
    agent: drafter
  - action: draft.save
    text: "{{steps.draft.text}}"
`;
		const { db } = await setup('name: x\non:\n  kind: message.sent\nsteps:\n  - action: stop\n');
		const provider = await createProvider(db, ME, {
			name: 'Local',
			kind: 'openai-chat',
			baseUrl: 'http://127.0.0.1:11434/v1',
			defaultModel: 'm'
		});
		await createLocalAgent(db, ME, {
			name: 'Drafter',
			slug: 'drafter',
			kind: 'prompt',
			providerId: provider.id,
			scopes: ['messages:read'],
			contextConfig: { messagesLimit: 2 },
			userPromptTemplate: '{{augmented.messages}}'
		});
		await createRule(db, ME, { yaml, enabled: true });

		const asked: string[] = [];
		let during: (() => Promise<void>) | undefined;
		const model = vi.fn<typeof fetch>(async (_url, init) => {
			asked.push(String(init?.body));
			await during?.();
			during = undefined;
			return Response.json({
				id: 'c',
				object: 'chat.completion',
				created: 1,
				model: 'm',
				choices: [
					{
						index: 0,
						finish_reason: 'stop',
						message: { role: 'assistant', content: `Draft ${asked.length}` }
					}
				]
			});
		});

		for (const [i, id] of ['m1', 'm2', 'm3', 'm4'].entries()) await arrive(db, id, at(i / 10));
		during = async () => arrive(db, 'late', at(6));
		await runDuePending(db, { now: at(6), fetchImpl: model });
		for (const id of ['m1', 'm2', 'm3', 'm4']) expect(asked[0]).toContain(`Words of ${id}`);
		expect(await drafts(db)).toEqual([]);

		await runDuePending(db, { now: at(11), fetchImpl: model });
		expect(await drafts(db)).toEqual(['Draft 2']);
		expect(await waiting(db)).toEqual([]);
	});

	it('runs a rule without settle at once', async () => {
		const { db } = await setup(RULE.replace('  settle: 5m\n  maxWait: 15m\n', ''));
		await arrive(db, 'm1', at(0));
		expect(await drafts(db)).toEqual(['Answering m1']);
		expect(await waiting(db)).toEqual([]);
	});

	it('refuses a maxWait with no settle, or shorter than it', () => {
		for (const yaml of [
			RULE.replace('  settle: 5m\n', ''),
			RULE.replace('15m', '1m'),
			RULE.replace('5m', '5 minutes')
		]) {
			expect(parseAutomationYaml(yaml).ok).toBe(false);
		}
	});
});

describe("one pending draft a chat for each rule's drafts", () => {
	const save = (db: Db, text: string, minutes: number, ruleId?: string) =>
		saveDraft(db, ME, {
			conversationId: CHAT,
			text,
			by: 'test',
			ruleId,
			basedOnMessageAt: at(minutes)
		});

	it('replaces the earlier one', async () => {
		const { db } = await setup();
		await save(db, 'first', 0, 'r');
		await save(db, 'second', 1, 'r');
		expect(await drafts(db)).toEqual(['second']);
	});

	it('keeps the newer when an older run finishes last', async () => {
		const { db } = await setup();
		await save(db, 'newer', 1, 'r');
		expect((await save(db, 'older', 0, 'r')).added).toBe(false);
		expect(await drafts(db)).toEqual(['newer']);
	});

	it("leaves manual, agent and other rules' drafts alone", async () => {
		const { db } = await setup();
		await save(db, 'by an agent', 0);
		await save(db, 'other rule', 0, 'other');
		await save(db, 'mine', 1, 'r');
		await save(db, 'mine again', 2, 'r');
		expect((await drafts(db)).sort()).toEqual(['by an agent', 'mine again', 'other rule']);
	});
});

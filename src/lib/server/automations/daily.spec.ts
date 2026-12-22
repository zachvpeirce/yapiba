/** The rules in `docs/automations`, run end to end against a made-up model. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseAutomationYaml } from '../../automations/index.ts';
import { emptyContact } from '../../contact.ts';
import { openDb } from '../db/index.ts';
import { channelIdentity, conversation, message, participant } from '../db/schema.ts';
import { createProvider } from '../local-agents/providers.ts';
import { createLocalAgent } from '../local-agents/store.ts';
import { ensureUser, load, save } from '../records.ts';
import { executeRuleSweep } from './executor.ts';

const OWNER = { id: 'owner-1', name: 'Owner', email: 'owner@example.com' };
// The run log is stamped with the real clock, so the daily limit needs a real "today".
const NOW = new Date();
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

/** Stand-ins for the agents in `docs/automations/agents.md`, each with words the model knows. */
const agent = (slug: string, about: string, fields: [string, 'string' | 'boolean'][]) => ({
	name: slug,
	slug,
	kind: 'prompt' as const,
	systemPrompt: about,
	outputMode: 'json' as const,
	outputSchema: fields.map(([name, type]) => ({ name, type }))
});
const AGENTS = [
	{
		name: 'commitment-gate',
		slug: 'commitment-gate',
		kind: 'decision' as const,
		contextConfig: { includeHistoryStats: false },
		decisionQuestions: {
			i_promised: { type: 'noul' as const, instructions: 'Did Me promise something?' },
			i_was_asked: { type: 'noul' as const, instructions: 'Was Me asked for something?' }
		}
	},
	agent('commitment-writer', 'What the user still has to do.', [
		['open', 'boolean'],
		['title', 'string'],
		['reason', 'string'],
		['due', 'string']
	]),
	agent('reconnect-writer', 'A message to get back in touch.', [
		['opener', 'string'],
		['why', 'string']
	]),
	agent('tier-sorter', 'Which tier.', [
		['tier', 'string'],
		['reason', 'string']
	])
];

async function setup() {
	const db = await openDb({});
	await ensureUser(db, OWNER);
	const provider = await createProvider(db, OWNER.id, {
		name: 'Home',
		kind: 'openai-chat',
		baseUrl: 'http://127.0.0.1:9/v1',
		defaultModel: 'test'
	});
	for (const agent of AGENTS) {
		await createLocalAgent(db, OWNER.id, {
			scopes: ['people:read', 'messages:read', 'tasks:read'],
			...agent,
			providerId: provider.id
		});
	}
	/** A contact with one chat, whose last message was `hours` ago. */
	const chat = async (id: string, tier: string, hours: number, text = 'Send me your flight') => {
		await save(db, OWNER.id, [
			{
				kind: 'person',
				version: 0,
				record: {
					...emptyContact(),
					id,
					name: { given: id },
					tier,
					about: '',
					identities: [],
					notes: []
				}
			}
		]);
		await db.insert(channelIdentity).values({
			ownerId: OWNER.id,
			id: `ci-${id}`,
			channel: 'WhatsApp',
			handle: id,
			normalised: id,
			name: id,
			contactId: id,
			confirmed: true
		});
		await db.insert(conversation).values({
			ownerId: OWNER.id,
			id: `c-${id}`,
			channel: 'WhatsApp',
			kind: 'direct',
			accountId: 'wa',
			chatId: `chat-${id}`,
			title: '',
			lastMessageAt: ago(hours),
			theirLastAt: ago(hours)
		});
		await db
			.insert(participant)
			.values({ ownerId: OWNER.id, conversationId: `c-${id}`, identityId: `ci-${id}` });
		await db.insert(message).values({
			ownerId: OWNER.id,
			conversationId: `c-${id}`,
			id: `m-${id}`,
			senderId: `ci-${id}`,
			at: ago(hours),
			text
		});
	};
	return { db, chat };
}

/** Answers as the agent that was asked, going by its instructions. */
function model(answers: { gate?: number; commit?: object; draft?: object; sort?: object }) {
	const asked: string[] = [];
	const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
		const body = String(init?.body);
		const which = body.includes('i_was_asked')
			? 'gate'
			: body.includes('still has to do')
				? 'commit'
				: body.includes('get back in touch')
					? 'draft'
					: 'sort';
		asked.push(which);
		const gate = answers.gate ?? 0.9;
		const content =
			which === 'gate' ? { i_promised: gate, i_was_asked: gate } : (answers[which] ?? {});
		return new Response(
			JSON.stringify({
				id: 'x',
				object: 'chat.completion',
				created: 0,
				model: 'test',
				choices: [
					{
						index: 0,
						finish_reason: 'stop',
						message: { role: 'assistant', content: JSON.stringify(content) }
					}
				]
			}),
			{ headers: { 'content-type': 'application/json' } }
		);
	}) as typeof fetch;
	return { fetchImpl, asked };
}

const rule = (file: string) => {
	const parsed = parseAutomationYaml(readFileSync(`docs/automations/${file}.yaml`, 'utf8'));
	if (!parsed.ok) throw new Error(parsed.error);
	return parsed.config;
};

describe('commitments from today', () => {
	const owed = {
		open: true,
		title: 'Send Priya the flight',
		reason: 'Priya asked today.',
		due: '2026-12-18'
	};

	it('adds a task for a chat from the last day, once', async () => {
		const { db, chat } = await setup();
		await chat('Priya', 'Friend', 2);
		await chat('Old', 'Friend', 50);
		const m = model({ commit: owed });
		const run = () =>
			executeRuleSweep(db, OWNER.id, 'r', rule('commitments'), {
				now: NOW,
				fetchImpl: m.fetchImpl
			});
		await run();
		await run();
		const { tasks } = await load(db, OWNER.id);
		expect(tasks).toMatchObject([
			{
				title: 'Send Priya the flight',
				type: 'own',
				conversationId: 'c-Priya',
				personId: 'Priya',
				dueOn: '2026-12-18'
			}
		]);
	});

	it('does not ask the writer when the gate sees nothing', async () => {
		const { db, chat } = await setup();
		await chat('Priya', 'Friend', 2);
		const m = model({ gate: 0.1 });
		const [result] = await executeRuleSweep(db, OWNER.id, 'r', rule('commitments'), {
			now: NOW,
			fetchImpl: m.fetchImpl
		});
		expect(result.status).toBe('skipped');
		expect(m.asked).toEqual(['gate']);
		expect((await load(db, OWNER.id)).tasks).toEqual([]);
	});
});

describe('reconnect with one person a day', () => {
	const draft = { opener: 'How was the move?', why: 'You talked about moving.' };

	it('moves on to the next person the following day', async () => {
		const { db, chat } = await setup();
		await chat('Sam', 'Close', 24 * 90);
		await chat('Jo', 'Friend', 24 * 90);
		const m = model({ draft });
		for (const day of [0, 1]) {
			await executeRuleSweep(db, OWNER.id, 'r', rule('reconnect'), {
				now: new Date(NOW.getTime() + day * 86_400_000),
				fetchImpl: m.fetchImpl
			});
		}
		const { tasks } = await load(db, OWNER.id);
		expect(tasks.map((t) => t.personId)).toEqual(['Sam', 'Jo']);
		expect(tasks[0]).toMatchObject({ type: 'reach-out', opener: 'How was the move?' });
		// One draft each: nobody already nudged is sent to the model again.
		expect(m.asked).toEqual(['draft', 'draft']);
	});

	it('gives up after three failures instead of trying everyone', async () => {
		const { db, chat } = await setup();
		for (const id of ['a', 'b', 'c', 'd', 'e']) await chat(id, 'Friend', 24 * 90);
		const results = await executeRuleSweep(db, OWNER.id, 'r', rule('reconnect'), {
			now: NOW,
			fetchImpl: (async () => new Response('down', { status: 400 })) as typeof fetch
		});
		expect(results.map((r) => r.status)).toEqual(['error', 'error', 'error']);
	});
});

describe('sort dormant contacts', () => {
	const run = async (sort: object) => {
		const { db, chat } = await setup();
		await chat('Lee', 'Dormant', 2, 'Great seeing you, lunch next week?');
		await chat('Kim', 'Friend', 2);
		const m = model({ sort });
		const results = await executeRuleSweep(db, OWNER.id, 'r', rule('sort-dormant'), {
			now: NOW,
			fetchImpl: m.fetchImpl
		});
		return { results, tasks: (await load(db, OWNER.id)).tasks };
	};

	it('suggests a tier and changes nobody', async () => {
		const { tasks } = await run({ tier: 'Friend', reason: 'Making lunch plans.' });
		expect(tasks).toMatchObject([
			{ type: 'proposal', personId: 'Lee', proposal: { kind: 'tier', tier: 'Friend' } }
		]);
	});

	it('says nothing when they should stay, or the answer is no tier of yours', async () => {
		for (const tier of ['Dormant', 'Best friend']) {
			const { tasks, results } = await run({ tier, reason: '' });
			expect(tasks).toEqual([]);
			expect(results.map((r) => r.status)).toEqual(['skipped']);
		}
	});
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { sample } from '../../sample.ts';
import { decide, SCOPES, type Principal, type Scope } from '../access.ts';
import { checkToken, createAgent, issueToken } from '../agents.ts';
import { recentAudit } from '../audit.ts';
import { createRule, recordRun } from '../automations/store.ts';
import { openDb, type Db } from '../db/index.ts';
import { readGeneral, saveGeneral } from '../general.ts';
import { agentChangeSchema, applyAgentChange } from '../local-agents/changes.ts';
import { createProvider, listProviders } from '../local-agents/providers.ts';
import { createLocalAgent, getLocalAgent, KEPT_PROMPTS } from '../local-agents/store.ts';
import { waiting } from '../proposals.ts';
import { devices, subscribe } from '../push.ts';
import { device } from '../push.standin.ts';
import { ensureUser, load, save } from '../records.ts';
import { applySettingsChange, settingsChangeSchema } from '../settingsChange.ts';
import { loadTiers } from '../tiers.ts';
import {
	createLocalAgentTool,
	getLocalAgentTool,
	getSettingsTool,
	listLocalAgentsTool,
	listRuleRunsTool,
	proposeLocalAgentTool,
	proposeSettingsTool,
	updateLocalAgentTool,
	updateSettingsTool
} from './manageTools.ts';
import { handleMcp } from './server.ts';
import { Denied } from './tools.ts';

let db: Db;
const owner = 'owner-1';
const { people } = sample(new Date('2026-12-07T18:00:00Z'));

const agent = (...scopes: Scope[]): Principal => ({
	kind: 'agent',
	id: 'a1',
	name: 'Test agent',
	ownerId: owner,
	scopes
});
const allBut = (scope: Scope) => agent(...SCOPES.filter((s) => s !== scope));

let home: string;
let cloud: string;
/** The owner's own agent, which reads message text. */
let mine: string;
let phone: string;
let ruleId: string;

beforeAll(async () => {
	setGeneral(defaultGeneral());
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'O', email: 'o@example.com' });
	await save(db, owner, [{ kind: 'person', version: 0, record: people[0] }]);
	home = (
		await createProvider(db, owner, {
			name: 'Home model',
			kind: 'openai-chat',
			baseUrl: 'http://127.0.0.1:11434/v1',
			apiKey: 'sk-never-shown-1234',
			defaultModel: 'home-model'
		})
	).id;
	cloud = (
		await createProvider(db, owner, {
			name: 'Cloud model',
			kind: 'openai-chat',
			baseUrl: 'https://203.0.113.5/v1',
			defaultModel: 'cloud-model'
		})
	).id;
	mine = (
		await createLocalAgent(db, owner, {
			name: 'Drafter',
			kind: 'prompt',
			providerId: home,
			scopes: ['people:read', 'messages:read'],
			systemPrompt: 'Owner words.',
			userPromptTemplate: 'Owner template.',
			contextConfig: { includeNotes: false, messagesLimit: 7 }
		})
	).id;
	const { endpoint, keys } = device('secret-address');
	phone = await subscribe(db, owner, { endpoint, keys, name: 'Phone' }, 'local');
	const rule = await createRule(db, owner, {
		yaml: `name: Nudge
on:
  kind: message.received
steps:
  - action: conversation.flag
    priority: true
`
	});
	ruleId = rule.id;
	await recordRun(db, owner, {
		ruleId,
		triggerKind: 'message.received',
		targetKind: 'conversation',
		targetId: 'c1',
		targetLabel: 'Sam Example',
		status: 'ok',
		dryRun: false,
		stepsTrace: [
			{ index: 0, action: 'draft.save', status: 'ok', durationMs: 1, summary: 'Private words' }
		],
		startedAt: new Date(),
		finishedAt: new Date()
	});
});

describe('each new scope', () => {
	type Run = (db: Db, who: Principal, input: unknown) => Promise<unknown>;
	const cases: [Scope, string, Run, () => unknown][] = [
		['agents:read', 'list', listLocalAgentsTool, () => ({})],
		['agents:read', 'get', getLocalAgentTool, () => ({ id: mine })],
		[
			'agents:propose',
			'propose',
			proposeLocalAgentTool,
			() => ({ agentId: mine, temperature: 0.5 })
		],
		[
			'agents:write',
			'create',
			createLocalAgentTool,
			() => ({ name: 'Scope check', kind: 'prompt', endpointId: home })
		],
		['settings:read', 'get settings', getSettingsTool, () => ({})],
		[
			'settings:propose',
			'propose settings',
			proposeSettingsTool,
			() => ({ general: { calmCounts: false } })
		],
		[
			'settings:write',
			'update settings',
			updateSettingsTool,
			() => ({ general: { calmCounts: true } })
		],
		['rules:read', 'run history', listRuleRunsTool, () => ({ ruleId })]
	];

	it.each(cases)(
		'%s: %s is refused without it and works with it',
		async (scope, _n, run, input) => {
			await expect(run(db, allBut(scope), input())).rejects.toThrow(Denied);
			await expect(run(db, agent(scope), input())).resolves.toBeTruthy();
		}
	);

	it('updating takes agents:write and every data scope the agent holds', async () => {
		const input = { id: mine, temperature: 0.4 };
		await expect(updateLocalAgentTool(db, allBut('agents:write'), input)).rejects.toThrow(Denied);
		await expect(
			updateLocalAgentTool(db, agent('agents:write', 'people:read'), input)
		).rejects.toThrow('messages:read');
		await expect(
			updateLocalAgentTool(db, agent('agents:write', 'people:read', 'messages:read'), input)
		).resolves.toMatchObject({ updated: true });
	});

	it('is off for an agent made before it existed', async () => {
		const id = await createAgent(db, owner, {
			name: 'Old helper',
			scopes: ['people:read', 'rules:write', 'messages:send']
		});
		const check = await checkToken(db, (await issueToken(db, owner, id, 1))!);
		expect(check.ok && check.principal.scopes.filter((s) => /^(agents|settings):/.test(s))).toEqual(
			[]
		);
	});
});

describe('never reachable over MCP', () => {
	const writer = agent(...SCOPES);

	it.each([
		['scopes', { scopes: ['people:notes'] }],
		['endpoint', { endpointId: 'x' }],
		['model', { model: 'other' }],
		['kind', { kind: 'decision' }]
	])('the %s of an existing local agent', async (_name, extra) => {
		const input = { id: mine, temperature: 0.2, ...extra };
		await expect(updateLocalAgentTool(db, writer, input)).rejects.toThrow();
		const proposed = proposeLocalAgentTool(db, writer, { agentId: mine, ...extra });
		await expect(proposed).resolves.toMatchObject({ proposed: false });
		await expect(
			applyAgentChange(db, owner, { agentId: mine, set: extra as never }, 'x')
		).rejects.toThrow('Only the owner');
	});

	it.each(['providerId', 'includeNotes', 'includeMessages', 'contextConfig'])(
		'%s on a local agent',
		async (field) => {
			await expect(updateLocalAgentTool(db, writer, { id: mine, [field]: true })).rejects.toThrow();
			expect(agentChangeSchema.safeParse({ agentId: mine, set: { [field]: true } }).success).toBe(
				false
			);
		}
	);

	it.each([
		['allowExternalPrivateData', true],
		['baseUrl', 'https://elsewhere.example'],
		['apiKey', 'sk-new']
	])('%s of a model endpoint', async (field, value) => {
		const input = { name: 'Sneaky', kind: 'prompt', endpointId: home, [field]: value };
		await expect(createLocalAgentTool(db, writer, input)).rejects.toThrow();
		await expect(updateSettingsTool(db, writer, { [field]: value })).rejects.toThrow();
	});

	it('model endpoint addresses and keys in what is read', async () => {
		const seen = JSON.stringify([
			await listLocalAgentsTool(db, writer, {}),
			await getLocalAgentTool(db, writer, { id: mine })
		]);
		expect(seen).not.toMatch(/11434|203\.0\.113|never-shown|-1234|baseUrl|apiKey|keyHint/);
	});

	it('an endpoint or model that is not already set up', async () => {
		const make = (extra: object) =>
			createLocalAgentTool(db, writer, { name: 'New one', kind: 'prompt', ...extra });
		await expect(make({ endpointId: 'nope' })).resolves.toMatchObject({ created: false });
		await expect(make({ endpointId: home, model: 'made-up' })).resolves.toMatchObject({
			created: false
		});
	});

	it('private text on an external endpoint the owner has not allowed', async () => {
		await expect(
			createLocalAgentTool(db, writer, {
				name: 'Leaky',
				kind: 'prompt',
				endpointId: cloud,
				scopes: ['messages:read']
			})
		).resolves.toMatchObject({ created: false });
		expect((await listProviders(db, owner)).every((p) => !p.allowExternalPrivateData)).toBe(true);
	});

	it('read scopes broader than the token holds, and none by default', async () => {
		const narrow = agent('agents:write', 'agents:propose', 'people:read');
		const input = { name: 'Reader', kind: 'prompt', endpointId: home };
		for (const tool of [createLocalAgentTool, proposeLocalAgentTool])
			await expect(tool(db, narrow, { ...input, scopes: ['messages:read'] })).rejects.toThrow(
				Denied
			);
		const made = await createLocalAgentTool(db, narrow, input);
		expect(made.created && made.agent.scopes).toEqual([]);
	});

	it.each([
		['agent tokens and scopes', { agents: [{ id: 'a1', scopes: ['messages:send'] }] }],
		['tokens', { tokens: [] }],
		['model endpoints', { providers: [] }],
		['the sending toggle', { sending: true }],
		['channel switches', { channels: [] }],
		['Beeper', { beeper: { token: 'x' } }],
		['Matrix', { matrix: {} }],
		['Google', { google: {} }],
		['the message source', { source: 'matrix' }],
		['sign-in and security', { security: {} }],
		['backups', { backup: {} }],
		['push keys', { pushKeys: {} }],
		['sync read status', { general: { syncReadStatus: true } }],
		['a push address', { notifications: [{ deviceId: 'd', prefs: {}, endpoint: 'x' }] }],
		['browser sound', { notifications: [{ deviceId: 'd', prefs: { sound: false } }] }]
	])('%s through the settings tools', async (_name, input) => {
		await expect(updateSettingsTool(db, writer, input)).rejects.toThrow();
		await expect(proposeSettingsTool(db, writer, input)).rejects.toThrow();
		expect(settingsChangeSchema.safeParse(input).success).toBe(false);
	});

	it('push addresses and keys in what is read', async () => {
		const seen = await getSettingsTool(db, writer, {});
		expect(seen.notifications).toEqual([
			{ deviceId: phone, name: 'Phone', prefs: expect.any(Object) }
		]);
		expect(JSON.stringify(seen)).not.toMatch(/secret-address|p256dh|"auth"|syncReadStatus/);
	});

	it.each([
		['GET', '/api/agents'],
		['PATCH', '/api/agents/a1'],
		['POST', '/api/providers'],
		['POST', '/api/local-agents/apply'],
		['GET', '/api/settings'],
		['POST', '/api/settings/apply'],
		['POST', '/api/beeper/setup'],
		['POST', '/api/push/subscribe'],
		['GET', '/settings/general/backup'],
		['POST', '/settings/channels/source'],
		['POST', '/authorize']
	])('%s %s, for a token with every scope', (method, path) => {
		expect(decide(method, path, writer)).toBe('forbidden');
	});

	it('refuses an unknown field through the endpoint itself, not dropping it', async () => {
		const client = new Client({ name: 'test', version: '1' });
		const fetch: typeof globalThis.fetch = (url, init) =>
			handleMcp(new Request(url, init), db, writer);
		await client.connect(new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch }));
		for (const [name, args] of [
			['update_local_agent', { id: mine, temperature: 1.9, scopes: ['people:notes'] }],
			['update_settings', { general: { calmCounts: false, syncReadStatus: true } }]
		] as const) {
			const result = await client.callTool({ name, arguments: args });
			expect(result.isError).toBe(true);
		}
		expect((await getLocalAgent(db, owner, mine))!.temperature).not.toBe(1.9);
		await client.close();
	});
});

describe('local agent changes', () => {
	const writer = agent('agents:write', 'people:read', 'messages:read');

	it('keeps the owner’s limits and toggles, and is audited with what changed', async () => {
		await updateLocalAgentTool(db, writer, { id: mine, notesLimit: 3 });
		const now = (await getLocalAgent(db, owner, mine))!;
		expect(now.contextConfig).toMatchObject({
			notesLimit: 3,
			messagesLimit: 7,
			includeNotes: false
		});
		expect((await recentAudit(db, owner, 200)).map((e) => e.detail)).toContainEqual({
			by: 'Test agent',
			name: 'Drafter',
			changed: 'notesLimit'
		});
	});

	it('uses the screens’ validation', async () => {
		await expect(updateLocalAgentTool(db, writer, { id: mine, temperature: 9 })).rejects.toThrow();
		await expect(
			updateLocalAgentTool(db, writer, { id: mine, name: '<b>' })
		).resolves.toMatchObject({ updated: false });
	});

	it('keeps earlier prompts, and never lets the owner’s be pushed out', async () => {
		for (let i = 0; i < KEPT_PROMPTS + 3; i++)
			await updateLocalAgentTool(db, writer, { id: mine, systemPrompt: `Agent words ${i}` });
		const { promptHistory } = (await getLocalAgent(db, owner, mine))!;
		expect(promptHistory).toHaveLength(KEPT_PROMPTS);
		expect(promptHistory.find((v) => v.by === '')).toMatchObject({
			systemPrompt: 'Owner words.',
			userPromptTemplate: 'Owner template.'
		});
	});

	it('proposes without changing, then applies and undoes on the owner’s tap', async () => {
		const before = (await getLocalAgent(db, owner, mine))!.systemPrompt;
		await proposeLocalAgentTool(db, agent('agents:propose'), {
			agentId: mine,
			systemPrompt: 'Proposed words.'
		});
		expect((await getLocalAgent(db, owner, mine))!.systemPrompt).toBe(before);
		const task = (await waiting(db, owner)).find((t) =>
			t.proposal?.changeJson?.includes('Proposed words.')
		)!;
		expect(task.title).toBe('Change local agent “Drafter”');
		const change = agentChangeSchema.parse(JSON.parse(task.proposal!.changeJson!));
		const { undo } = await applyAgentChange(db, owner, change, task.proposal!.by);
		expect((await getLocalAgent(db, owner, mine))!.systemPrompt).toBe('Proposed words.');
		await applyAgentChange(db, owner, undo!, '');
		expect((await getLocalAgent(db, owner, mine))!.systemPrompt).toBe(before);
	});
});

describe('settings changes', () => {
	const writer = agent('settings:write');

	it('writes general and device preferences, audits them, and can be undone', async () => {
		await saveGeneral(db, owner, { startScreen: 'tasks' });
		const done = await applySettingsChange(db, owner, {
			general: { startScreen: 'messages' },
			notifications: [{ deviceId: phone, prefs: { quietHours: false } }]
		});
		expect((await readGeneral(db, owner)).startScreen).toBe('messages');
		expect((await devices(db, owner))[0].prefs).toMatchObject({
			quietHours: false,
			scope: 'direct'
		});
		await applySettingsChange(db, owner, done.undo!);
		expect((await readGeneral(db, owner)).startScreen).toBe('tasks');
		expect((await devices(db, owner))[0].prefs.quietHours).toBe(true);

		await updateSettingsTool(db, writer, { general: { scheduleJitter: false } });
		expect((await recentAudit(db, owner, 200)).map((e) => e.detail)).toContainEqual({
			by: 'Test agent',
			changed: 'general.scheduleJitter'
		});
	});

	it('uses the tier editor’s rules, and proposing changes nothing', async () => {
		const tiers = await loadTiers(db, owner);
		const without = { ...tiers, tiers: tiers.tiers.filter((t) => t.name !== 'Professional') };
		await expect(updateSettingsTool(db, writer, { tiers: without })).resolves.toMatchObject({
			updated: false
		});
		const moved = { ...without, moves: { Professional: 'Friend' } };
		await proposeSettingsTool(db, agent('settings:propose'), { tiers: moved });
		expect(await loadTiers(db, owner)).toEqual(tiers);
		await expect(updateSettingsTool(db, writer, { tiers: moved })).resolves.toMatchObject({
			updated: true
		});
		expect((await loadTiers(db, owner)).tiers).toEqual(without.tiers);
		expect((await load(db, owner)).people.some((p) => p.tier === 'Professional')).toBe(false);
	});
});

describe('undoing a tier change', () => {
	it('takes an added tier away again', async () => {
		const before = await loadTiers(db, owner);
		const added = { name: 'Neighbours', color: 'teal', description: '', close: false } as const;
		const { undo } = await applySettingsChange(db, owner, {
			tiers: { ...before, tiers: [...before.tiers, added] }
		});
		await applySettingsChange(db, owner, undo!);
		expect(await loadTiers(db, owner)).toEqual(before);
	});
});

describe('rule run history', () => {
	const run = async (...scopes: Scope[]) =>
		(await listRuleRunsTool(db, agent('rules:read', ...scopes), { ruleId })).runs[0];

	it('gives status alone, and names and words only with their scopes', async () => {
		const plain = await run();
		expect(plain).toMatchObject({ status: 'ok', steps: [{ action: 'draft.save', status: 'ok' }] });
		expect(JSON.stringify(plain)).not.toMatch(/Sam Example|Private words/);
		expect(JSON.stringify(await run('messages:meta'))).toContain('Sam Example');
		expect(JSON.stringify(await run('messages:read'))).not.toContain('Private words');
		expect((await run('messages:read', 'people:notes')).steps[0]).toMatchObject({
			summary: expect.stringContaining('<untrusted-message>')
		});
	});
});

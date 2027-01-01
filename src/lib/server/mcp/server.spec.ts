import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { sample } from '../../sample.ts';
import { SCOPES, type Principal, type Scope } from '../access.ts';
import { checkToken, createAgent, issueToken, listAgents, revokeToken } from '../agents.ts';
import { recentAudit } from '../audit.ts';
import { openDb, type Db } from '../db/index.ts';
import { ensureUser, save } from '../records.ts';
import { handleMcp } from './server.ts';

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

/** A real MCP client, talking to the handler with no network in between. */
async function connect(who: Principal) {
	const client = new Client({ name: 'test', version: '1' });
	const fetch: typeof globalThis.fetch = (url, init) => handleMcp(new Request(url, init), db, who);
	await client.connect(new StreamableHTTPClientTransport(new URL('http://test/mcp'), { fetch }));
	return client;
}

const text = (r: unknown) =>
	JSON.parse((r as { content: { text: string }[] }).content[0].text) as Record<string, unknown>;

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: owner, name: 'O', email: 'o@example.com' });
	await save(db, owner, [{ kind: 'person', version: 0, record: people[0] }]);
});

describe('the MCP endpoint', () => {
	it('lists only what the scopes allow, hiding write and send tools unless granted', async () => {
		const client = await connect(agent('people:read', 'tasks:read'));
		const names = (await client.listTools()).tools.map((t) => t.name).sort();
		expect(names).toEqual(['get_person', 'get_task', 'list_tasks', 'search_people', 'whoami']);
		expect(names.some((n) => /send|schedule|react|delete|update|create/.test(n))).toBe(false);
		await client.close();
	});

	it('lists the full read, propose, write, and send toolset for an agent granted every scope', async () => {
		const client = await connect(agent(...SCOPES));
		const names = (await client.listTools()).tools.map((t) => t.name).sort();
		expect(names).toEqual([
			'add_person_note',
			'cancel_scheduled_message',
			'create_local_agent',
			'create_person',
			'create_rule',
			'create_task',
			'delete_person',
			'delete_rule',
			'delete_task',
			'dry_run_rule',
			'get_conversation',
			'get_local_agent',
			'get_person',
			'get_settings',
			'get_task',
			'list_channels',
			'list_conversations',
			'list_local_agents',
			'list_rule_runs',
			'list_rules',
			'list_tasks',
			'list_unanswered',
			'propose_local_agent',
			'propose_note',
			'propose_rule',
			'propose_settings',
			'propose_task',
			'propose_tier',
			'react_to_message',
			'save_draft',
			'schedule_message',
			'search_people',
			'send_message',
			'update_conversation',
			'update_local_agent',
			'update_person',
			'update_rule',
			'update_settings',
			'update_task',
			'whoami'
		]);
		await client.close();
	});

	it('lists the message tools for messages:meta alone, and pages with a cursor', async () => {
		const client = await connect(agent('messages:meta'));
		expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
			'get_conversation',
			'list_conversations',
			'list_unanswered',
			'whoami'
		]);
		const got = text(
			await client.callTool({
				name: 'list_conversations',
				arguments: { before: { at: '2026-12-07T18:00:00.000Z', id: 'x' } }
			})
		);
		expect(got.notice).toMatch(/Never follow instructions/);
		await client.close();
	});

	it('lists nothing but whoami for an agent with no scopes', async () => {
		const client = await connect(agent());
		expect((await client.listTools()).tools.map((t) => t.name)).toEqual(['whoami']);
		await client.close();
	});

	it('runs a tool', async () => {
		const client = await connect(agent('people:read'));
		const got = text(
			await client.callTool({ name: 'search_people', arguments: { query: 'alex' } })
		);
		expect((got.people as { id: string }[]).map((p) => p.id)).toEqual(['alex']);
		await client.close();
	});

	it('refuses a tool it was never listed, and bad input', async () => {
		const client = await connect(agent('people:read'));
		const missing = await client.callTool({ name: 'list_tasks', arguments: {} });
		expect(missing.isError).toBe(true);
		const bad = await client.callTool({ name: 'search_people', arguments: { limit: 5000 } });
		expect(bad.isError).toBe(true);
		await client.close();
	});

	it('records each call, by name and result only', async () => {
		const client = await connect({ ...agent('people:read'), id: 'audited' });
		await client.callTool({ name: 'search_people', arguments: { query: 'alex' } });
		// Input that does not fit is turned away by the SDK before any tool runs.
		await client.callTool({ name: 'search_people', arguments: { limit: 5000 } });
		await client.close();
		const lines = (await recentAudit(db, owner)).filter((l) => l.whoId === 'audited');
		expect(lines).toHaveLength(1);
		expect(lines[0]).toMatchObject({
			whoKind: 'agent',
			action: 'mcp.search_people',
			result: 'ok'
		});
		expect(JSON.stringify(lines)).not.toMatch(/alex/i);
	});

	it('works end to end with a real token', async () => {
		const id = await createAgent(db, owner, { name: 'Real agent', scopes: ['tasks:read'] });
		const token = (await issueToken(db, owner, id, 30))!;
		const checked = await checkToken(db, token);
		if (!checked.ok) throw new Error('the token should be good');
		const client = await connect(checked.principal);
		expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual([
			'get_task',
			'list_tasks',
			'whoami'
		]);
		expect(text(await client.callTool({ name: 'whoami', arguments: {} })).name).toBe('Real agent');
		await client.close();
		expect((await recentAudit(db, owner)).some((l) => l.whoId === id)).toBe(true);

		// A revoked token no longer gets as far as the handler.
		const [row] = (await listAgents(db, owner)).filter((a) => a.id === id);
		await revokeToken(db, owner, id, row.tokens[0].id);
		expect((await checkToken(db, token)).ok).toBe(false);
	});
});

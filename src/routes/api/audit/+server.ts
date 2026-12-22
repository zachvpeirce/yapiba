import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { listAgents } from '#lib/server/agents.ts';
import { recentAudit } from '#lib/server/audit.ts';
import { listRules } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listLocalAgents } from '#lib/server/local-agents/store.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const [mcpAgents, localAgents, rules] = await Promise.all([
		listAgents(db, who.ownerId),
		listLocalAgents(db, who.ownerId),
		listRules(db, who.ownerId)
	]);
	const names = new Map<string, string>([
		...mcpAgents.map((a) => [a.id, a.name] as const),
		...localAgents.map((a) => [a.id, `Local: ${a.name}`] as const),
		...rules.map((r) => [r.id, `Rule: ${r.name}`] as const)
	]);
	const events = (await recentAudit(db, who.ownerId, 50)).map((e) => ({
		...e,
		who: e.whoKind === 'user' ? 'You' : (names.get(e.whoId) ?? 'An agent that was removed')
	}));
	return json({ events });
};

import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	createLocalAgent,
	listLocalAgents,
	LOCAL_AGENT_SCOPES,
	LocalAgentError
} from '#lib/server/local-agents/store.ts';
import { localAgentBodySchema } from '#lib/server/local-agents/schema.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	return json({
		localAgents: await listLocalAgents(await getDb(dev), who.ownerId),
		scopes: LOCAL_AGENT_SCOPES
	});
};

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = localAgentBodySchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid local agent settings.');
	const db = await getDb(dev);
	try {
		const localAgent = await createLocalAgent(db, who.ownerId, parsed.data);
		await audit(db, { who, action: 'local_agent.create', target: localAgent.id, result: 'ok' });
		return json({ localAgent }, { status: 201 });
	} catch (err) {
		if (err instanceof LocalAgentError) error(400, err.message);
		throw err;
	}
};

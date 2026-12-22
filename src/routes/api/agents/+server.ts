import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner, SCOPES } from '#lib/server/access.ts';
import { createAgent, listAgents, Refused } from '#lib/server/agents.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listGrants } from '#lib/server/oauth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	return json({
		agents: await listAgents(db, who.ownerId),
		connections: await listGrants(db, who.ownerId),
		scopes: SCOPES
	});
};

const body = z.object({ name: z.string().max(100), scopes: z.array(z.string()).max(20) });

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = body.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const db = await getDb(dev);
	try {
		const id = await createAgent(db, who.ownerId, parsed.data);
		await audit(db, { who, action: 'agent.create', target: id, result: 'ok' });
		return json({ id });
	} catch (e) {
		if (e instanceof Refused) error(400, e.message);
		throw e;
	}
};

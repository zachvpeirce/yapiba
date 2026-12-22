import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { removeAgent, updateAgent } from '#lib/server/agents.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

const body = z.object({
	enabled: z.boolean().optional(),
	scopes: z.array(z.string()).max(20).optional()
});

export const PATCH: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = body.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const db = await getDb(dev);
	if (!(await updateAgent(db, who.ownerId, event.params.id, parsed.data)))
		error(404, 'No such agent.');
	// Only what was changed is written down.
	const detail: Record<string, number | boolean> = {};
	if (parsed.data.enabled !== undefined) detail.enabled = parsed.data.enabled;
	if (parsed.data.scopes) detail.scopes = parsed.data.scopes.length;
	await audit(db, { who, action: 'agent.update', target: event.params.id, result: 'ok', detail });
	return json({ ok: true });
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	if (!(await removeAgent(db, who.ownerId, event.params.id))) error(404, 'No such agent.');
	await audit(db, { who, action: 'agent.remove', target: event.params.id, result: 'ok' });
	return json({ ok: true });
};

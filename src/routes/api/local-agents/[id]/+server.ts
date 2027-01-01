import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	LocalAgentError,
	removeLocalAgent,
	updateLocalAgent
} from '#lib/server/local-agents/store.ts';
import { localAgentBodySchema } from '#lib/server/local-agents/schema.ts';
import type { RequestHandler } from './$types';

const patchBody = localAgentBodySchema.partial();

export const PATCH: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = patchBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid local agent update.');
	const db = await getDb(dev);
	try {
		const localAgent = await updateLocalAgent(db, who.ownerId, event.params.id, parsed.data);
		if (!localAgent) error(404, 'Local agent not found.');
		await audit(db, { who, action: 'local_agent.update', target: localAgent.id, result: 'ok' });
		return json({ localAgent });
	} catch (err) {
		if (err instanceof LocalAgentError) error(400, err.message);
		throw err;
	}
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const ok = await removeLocalAgent(db, who.ownerId, event.params.id);
	if (!ok) error(404, 'Local agent not found.');
	await audit(db, { who, action: 'local_agent.delete', target: event.params.id, result: 'ok' });
	return json({ ok: true });
};

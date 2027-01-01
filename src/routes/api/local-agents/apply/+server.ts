import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { agentChangeSchema, applyAgentChange } from '#lib/server/local-agents/changes.ts';
import { LocalAgentError } from '#lib/server/local-agents/store.ts';
import type { RequestHandler } from './$types';

/** The owner's tap on Apply, or its Undo. `by` is whose words the change is. */
const bodySchema = z.object({ change: agentChangeSchema, by: z.string().max(60).default('') });

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = bodySchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'That proposal can no longer be applied.');
	const db = await getDb(dev);
	try {
		const { agent, changed, undo } = await applyAgentChange(
			db,
			who.ownerId,
			parsed.data.change,
			parsed.data.by
		);
		await audit(db, {
			who,
			action: parsed.data.change.agentId ? 'local_agent.update' : 'local_agent.create',
			target: agent.id,
			result: 'ok',
			detail: { name: agent.name, changed: changed.join(', ') }
		});
		return json({ id: agent.id, undo });
	} catch (err) {
		if (err instanceof LocalAgentError) error(400, err.message);
		throw err;
	}
};

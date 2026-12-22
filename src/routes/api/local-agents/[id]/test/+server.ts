import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { buildAugmentedBundle, runLocalAgent } from '#lib/server/local-agents/runner.ts';
import { getLocalAgent, LocalAgentError } from '#lib/server/local-agents/store.ts';
import type { RequestHandler } from './$types';

const bodySchema = z.object({
	personId: z.string().min(1).max(200).optional(),
	conversationId: z.string().min(1).max(200).optional(),
	/** When true, only returns the augmented context preview without calling the model. */
	previewOnly: z.boolean().default(false)
});

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = bodySchema.safeParse(await event.request.json().catch(() => ({})));
	if (!parsed.success) error(400, 'Invalid test request.');
	const db = await getDb(dev);

	const agent = await getLocalAgent(db, who.ownerId, event.params.id);
	if (!agent) error(404, 'Local agent not found.');

	if (parsed.data.previewOnly) {
		const bundle = await buildAugmentedBundle(db, who.ownerId, agent, {
			personId: parsed.data.personId,
			conversationId: parsed.data.conversationId
		});
		return json({
			preview: {
				hasUntrustedText: bundle.hasUntrustedText,
				renderedState: bundle.renderedState,
				messageCount: bundle.messages.length,
				taskCount: bundle.tasks.length
			}
		});
	}

	try {
		const result = await runLocalAgent(db, who.ownerId, agent.id, {
			personId: parsed.data.personId,
			conversationId: parsed.data.conversationId
		});
		return json({ result });
	} catch (err) {
		if (err instanceof LocalAgentError) error(400, err.message);
		throw err;
	}
};

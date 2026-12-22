import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { ProviderError, testProviderConnection } from '#lib/server/local-agents/providers.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	try {
		const result = await testProviderConnection(await getDb(dev), who.ownerId, event.params.id);
		return json(result);
	} catch (err) {
		if (err instanceof ProviderError) error(404, err.message);
		throw err;
	}
};

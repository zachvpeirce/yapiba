import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { listRuns } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const runs = await listRuns(await getDb(dev), who.ownerId, event.params.id, 30);
	return json({ runs });
};

import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { getRun, listRuns } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const id = event.url.searchParams.get('run');
	// A run that is no longer kept is an answer, not an error.
	if (id) return json({ run: await getRun(db, who.ownerId, event.params.id, id) });
	return json({ runs: await listRuns(db, who.ownerId, event.params.id, 30) });
};

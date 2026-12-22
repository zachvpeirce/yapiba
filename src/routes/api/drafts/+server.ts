import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireScope } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { listPendingDrafts } from '#lib/server/drafts.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireScope(event, 'messages:meta');
	return json({ drafts: await listPendingDrafts(await getDb(dev), who.ownerId) });
};

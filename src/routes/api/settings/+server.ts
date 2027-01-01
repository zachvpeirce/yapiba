import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { readSettings } from '#lib/server/settingsChange.ts';
import type { RequestHandler } from './$types';

/** The settings an agent may propose changing, for the "before" of a proposal. */
export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	return json(await readSettings(await getDb(dev), who.ownerId));
};

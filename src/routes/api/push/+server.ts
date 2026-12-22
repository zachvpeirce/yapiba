import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { devices, pushKeys } from '#lib/server/push.ts';
import type { RequestHandler } from './$types';

/** The key to subscribe with, and the devices already subscribed. */
export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	// Where no device may be set up: practice data outside a dev server.
	const practice = !!process.env.YAP_SAMPLE && !dev;
	return json({
		practice,
		publicKey: practice ? null : (await pushKeys(db, who.ownerId)).publicKey,
		devices: await devices(db, who.ownerId)
	});
};

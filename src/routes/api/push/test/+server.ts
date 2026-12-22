import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { PushError, sendTest } from '#lib/server/push.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const body = z
		.object({ id: z.string().max(64) })
		.safeParse(await event.request.json().catch(() => null));
	if (!body.success) error(400, 'Not understood.');
	try {
		const options = { practiceTest: dev };
		return json({ sent: await sendTest(await getDb(dev), who.ownerId, body.data.id, options) });
	} catch (e) {
		if (e instanceof PushError) error(409, e.message);
		throw e;
	}
};

import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { signOutDevice } from '#lib/server/push.ts';
import type { RequestHandler } from './$types';

/** Signs one device out from another, such as a lost phone. */
export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const body = z
		.object({ id: z.string().max(64) })
		.safeParse(await event.request.json().catch(() => null));
	if (!body.success) error(400, 'Not understood.');
	const db = await getDb(dev);
	if (!(await signOutDevice(db, who.ownerId, body.data.id)))
		error(409, 'That device has no sign-in to end.');
	await audit(db, { who, action: 'push.device_signout', target: body.data.id, result: 'ok' });
	return json({ ok: true });
};

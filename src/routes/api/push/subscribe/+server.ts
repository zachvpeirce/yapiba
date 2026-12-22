import { dev } from '$app/env';
import { error, json, type RequestEvent } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getAuth } from '#lib/server/auth.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	devices,
	LOCAL_SESSION,
	prefsSchema,
	setPrefs,
	subscribe,
	subscriptionSchema,
	unsubscribe
} from '#lib/server/push.ts';
import type { RequestHandler } from './$types';

async function read<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
	const parsed = schema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	return parsed.data;
}

/** The sign-in this request came with, which the device's notifications then depend on. */
async function sessionOf(event: RequestEvent) {
	if (event.locals.user?.local) return LOCAL_SESSION;
	const found = await (await getAuth()).api.getSession({ headers: event.request.headers });
	if (!found) error(401, 'Sign in first.');
	return found.session.id;
}

/** A browser, or the Android app through UnifiedPush, asking to be notified. */
export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	// A dev server may, so a device can be tried with a test. A demo, built for production, may not.
	if (process.env.YAP_SAMPLE && !dev) error(403, 'Practice data never sends notifications.');
	const body = await read(event.request, subscriptionSchema);
	const db = await getDb(dev);
	const known = await devices(db, who.ownerId);
	const id = await subscribe(db, who.ownerId, body, await sessionOf(event));
	// A device registers again at each visit: only a new one is worth writing down.
	if (!known.some((d) => d.id === id))
		await audit(db, { who, action: 'push.subscribe', target: id, result: 'ok' });
	return json({ id });
};

/** That device's alert choices. */
export const PATCH: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const { id, prefs } = await read(
		event.request,
		z.object({ id: z.string().max(64), prefs: prefsSchema })
	);
	if (!(await setPrefs(await getDb(dev), who.ownerId, id, prefs))) error(404, 'No such device.');
	return json({ ok: true });
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const { id } = await read(event.request, z.object({ id: z.string().max(64) }));
	const db = await getDb(dev);
	await unsubscribe(db, who.ownerId, id);
	await audit(db, { who, action: 'push.unsubscribe', target: id, result: 'ok' });
	return json({ ok: true });
};

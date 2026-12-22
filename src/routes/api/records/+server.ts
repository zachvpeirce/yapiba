import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { can } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { syncSoon } from '#lib/server/google/connection.ts';
import { changeSchema, save } from '#lib/server/records.ts';
import type { RequestHandler } from './$types';

const body = z.object({ changes: z.array(changeSchema).max(5000) });

export const POST: RequestHandler = async ({ locals, request }) => {
	const user = locals.user;
	if (!user) error(401, 'Sign in first.');
	// Another website is refused for every route in the hook (`crossSite`).
	const isJson = request.headers.get('content-type')?.startsWith('application/json');
	if (!isJson) error(403, 'Not from this app.');

	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const allowed = parsed.data.changes.every((c) =>
		can(user, c.kind === 'person' ? 'people' : 'tasks')
	);
	if (!allowed) error(403, 'You do not have access to that.');

	const db = await getDb(dev);
	const results = await save(db, user.id, parsed.data.changes);
	if (results.some((r) => r.ok && r.kind === 'person')) syncSoon(db, dev, user.id);
	return json({ results });
};

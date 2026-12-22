import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { issueToken } from '#lib/server/agents.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

const body = z.object({ days: z.number().int().min(1).max(365).nullable() });

/** The token is in this answer only. It is not kept, so it cannot be shown again. */
export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = body.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const db = await getDb(dev);
	const token = await issueToken(db, who.ownerId, event.params.id, parsed.data.days);
	if (!token) error(404, 'No such agent.');
	await audit(db, { who, action: 'token.create', target: event.params.id, result: 'ok' });
	return json({ token }, { headers: { 'cache-control': 'no-store' } });
};

import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { revokeGrant } from '#lib/server/oauth.ts';
import type { RequestHandler } from './$types';

/** Ends one connector's sign-in (its tokens stop working at once). */
export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	if (!(await revokeGrant(db, who.ownerId, event.params.grantId)))
		error(404, 'No such connection.');
	await audit(db, { who, action: 'oauth.revoke', target: event.params.id, result: 'ok' });
	return json({ ok: true });
};

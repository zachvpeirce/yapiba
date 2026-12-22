import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { revokeToken } from '#lib/server/agents.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const { id, tokenId } = event.params;
	if (!(await revokeToken(db, who.ownerId, id, tokenId))) error(404, 'No such token.');
	await audit(db, { who, action: 'token.revoke', target: id, result: 'ok' });
	return json({ ok: true });
};

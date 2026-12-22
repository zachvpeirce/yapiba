/**
 * Owner only: which source messages come from, and the Matrix connection. The token is never
 * logged or returned.
 */
import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { chooseSource } from '#lib/server/backend/choice.ts';
import { BackendError } from '#lib/server/backend/index.ts';
import { refreshIngest } from '#lib/server/beeper/connection.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	connectMatrix,
	disconnectMatrix,
	removeBridges,
	saveBridges,
	setMatrixSending,
	tryMatrix
} from '#lib/server/matrix/connection.ts';
import { sourceStatus } from '#lib/server/source.ts';
import type { RequestHandler } from './$types';

const address = z.string().trim().min(1).max(300);
const token = z.string().trim().min(1).max(2000);
const asked = z.discriminatedUnion('action', [
	z.object({ action: z.literal('choose'), source: z.enum(['beeper', 'matrix']) }),
	z.object({ action: z.literal('test'), address, token }),
	z.object({ action: z.literal('connect'), address, token }),
	z.object({ action: z.literal('disconnect') }),
	z.object({
		action: z.literal('bridges'),
		bridges: z.string().trim().min(1).max(4000),
		secret: z.string().trim().min(1).max(500)
	}),
	z.object({ action: z.literal('removeBridges') }),
	z.object({ action: z.literal('setSending'), enabled: z.boolean() })
]);

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	return json(await sourceStatus(await getDb(dev), who.ownerId));
};

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const isJson = event.request.headers.get('content-type')?.startsWith('application/json');
	if (!isJson) error(403, 'Not from this app.');
	if (process.env.YAP_SAMPLE) {
		return json({ problem: 'Off while practice data is showing.' }, { status: 409 });
	}
	const parsed = asked.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const body = parsed.data;
	const db = await getDb(dev);
	const record = (action: string, detail?: Record<string, boolean>, target?: string) =>
		audit(db, { who, action, target, result: 'ok', detail });

	try {
		if (body.action === 'choose') {
			await chooseSource(db, who.ownerId, body.source);
			await record('messages.source', undefined, body.source);
			refreshIngest();
		} else if (body.action === 'test') {
			const { userId } = await tryMatrix(body.address, body.token);
			return json({ userId });
		} else if (body.action === 'connect') {
			await connectMatrix(db, who.ownerId, body.address, body.token);
			await record('matrix.connected');
			refreshIngest();
		} else if (body.action === 'disconnect') {
			await disconnectMatrix(db, who.ownerId);
			await record('matrix.disconnected');
			refreshIngest();
		} else if (body.action === 'bridges') {
			await saveBridges(db, who.ownerId, body.bridges, body.secret);
			await record('matrix.bridges.saved');
			refreshIngest();
		} else if (body.action === 'removeBridges') {
			await removeBridges(db, who.ownerId);
			await record('matrix.bridges.removed');
			refreshIngest();
		} else {
			if (!(await setMatrixSending(db, who.ownerId, body.enabled))) {
				return json({ problem: 'Sending cannot be switched on here yet.' }, { status: 400 });
			}
			await record('matrix.sending.toggle', { enabled: body.enabled });
		}
	} catch (caught) {
		// Our own words only, never the token or what was answered.
		if (!(caught instanceof BackendError)) throw caught;
		return json({ problem: caught.message }, { status: 400 });
	}
	return json(await sourceStatus(db, who.ownerId));
};

/**
 * `GET` gives a file: one in a stored message, or one you are sending. `PUT` keeps one you chose
 * until it has gone. Nothing here sends.
 */
import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { cleanName, cleanType, MAX_FILE } from '#lib/files.ts';
import { can } from '#lib/server/access.ts';
import { BackendError } from '#lib/server/backend/index.ts';
import { readerFor } from '#lib/server/beeper/connection.ts';
import { getDb } from '#lib/server/db/index.ts';
import { fileHeaders, serveAttachment } from '#lib/server/files.ts';
import { canSend, keepFile, keptFile, Refused } from '#lib/server/outbox.ts';
import type { RequestHandler } from './$types';

const outboxId = z.uuid();
const wanted = z.object({
	chat: z.string().min(1).max(200),
	message: z.string().min(1).max(500),
	n: z.coerce.number().int().min(0).max(100),
	poster: z.literal('1').optional()
});

function allow(user: App.Locals['user']) {
	if (!user) error(401, 'Sign in first.');
	if (!can(user, 'messaging')) error(403, 'You do not have access to that.');
	return user;
}

export const GET: RequestHandler = async ({ locals, url, request }) => {
	const user = allow(locals.user);
	const db = await getDb(dev);

	const sending = url.searchParams.get('outbox');
	if (sending !== null) {
		const id = outboxId.safeParse(sending);
		const kept = id.success ? await keptFile(db, user.id, id.data) : undefined;
		if (!kept) error(404, 'That file is not here.');
		return new Response(new Uint8Array(kept.data), {
			headers: fileHeaders(kept.mimeType, kept.name)
		});
	}

	const asked = wanted.safeParse(Object.fromEntries(url.searchParams));
	if (!asked.success) error(400, 'Not understood.');
	const reader = await readerFor(db, user.id).catch(() => undefined);
	if (!reader) error(404, 'That file is not here.');
	let found: Response | undefined;
	try {
		const { poster, ...rest } = asked.data;
		const range = request.headers.get('range') ?? undefined;
		found = await serveAttachment(db, user.id, reader, { ...rest, poster: !!poster }, range);
	} catch (caught) {
		if (caught instanceof BackendError) error(502, caught.message);
		throw caught;
	}
	if (!found) error(404, 'That file is not here.');
	return found;
};

// The content type and the extra headers mean another website cannot make this request.
export const PUT: RequestHandler = async ({ locals, url, request }) => {
	const user = allow(locals.user);
	const type = request.headers.get('content-type');
	if (type !== 'application/octet-stream') {
		error(403, 'Not from this app.');
	}
	const db = await getDb(dev);
	if (!(await canSend(db, user.id))) error(409, 'Sending is not set up.');
	const id = outboxId.safeParse(url.searchParams.get('outbox'));
	if (!id.success) error(400, 'Not understood.');
	if (Number(request.headers.get('content-length')) > MAX_FILE) error(413, 'Too big.');

	let name = 'file';
	try {
		name = cleanName(decodeURIComponent(request.headers.get('x-file-name') ?? ''));
	} catch {
		// A name that cannot be read is not worth refusing the file for.
	}
	const mimeType = cleanType(request.headers.get('x-file-type') ?? '');
	const data = new Uint8Array(await request.arrayBuffer());
	try {
		await keepFile(db, user.id, id.data, { name, mimeType, data });
	} catch (caught) {
		if (caught instanceof Refused) return json({ refused: caught.message });
		throw caught;
	}
	return json({});
};

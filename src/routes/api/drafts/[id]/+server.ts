import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireScope } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { setDraftStatus } from '#lib/server/drafts.ts';
import type { RequestHandler } from './$types';

const patchBody = z.object({
	status: z.enum(['pending', 'dismissed', 'used'])
});

export const PATCH: RequestHandler = async (event) => {
	const who = requireScope(event, 'messages:meta');
	const parsed = patchBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid draft update.');
	const ok = await setDraftStatus(
		await getDb(dev),
		who.ownerId,
		event.params.id,
		parsed.data.status
	);
	if (!ok) error(404, 'Draft not found.');
	return json({ ok: true });
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireScope(event, 'messages:meta');
	const ok = await setDraftStatus(await getDb(dev), who.ownerId, event.params.id, 'dismissed');
	if (!ok) error(404, 'Draft not found.');
	return json({ ok: true });
};

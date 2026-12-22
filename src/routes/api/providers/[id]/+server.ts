import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	ProviderError,
	removeProvider,
	updateProvider
} from '#lib/server/local-agents/providers.ts';
import type { RequestHandler } from './$types';

const patchBody = z.object({
	name: z.string().min(1).max(100).optional(),
	kind: z.enum(['openai-chat', 'systemone-decision']).optional(),
	baseUrl: z.string().min(1).max(500).optional(),
	apiKey: z.string().max(500).optional(),
	defaultModel: z.string().max(160).optional(),
	allowExternalPrivateData: z.boolean().optional(),
	enabled: z.boolean().optional()
});

export const PATCH: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = patchBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid endpoint update.');
	const db = await getDb(dev);
	try {
		const provider = await updateProvider(db, who.ownerId, event.params.id, parsed.data);
		if (!provider) error(404, 'Endpoint not found.');
		await audit(db, { who, action: 'provider.update', target: provider.id, result: 'ok' });
		return json({ provider });
	} catch (err) {
		if (err instanceof ProviderError) error(400, err.message);
		throw err;
	}
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const ok = await removeProvider(db, who.ownerId, event.params.id);
	if (!ok) error(404, 'Endpoint not found.');
	await audit(db, { who, action: 'provider.delete', target: event.params.id, result: 'ok' });
	return json({ ok: true });
};

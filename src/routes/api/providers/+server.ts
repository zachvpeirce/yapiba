import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	createProvider,
	listProviders,
	ProviderError
} from '#lib/server/local-agents/providers.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	return json({ providers: await listProviders(await getDb(dev), who.ownerId) });
};

const createBody = z.object({
	name: z.string().min(1).max(100),
	kind: z.enum(['openai-chat', 'systemone-decision']),
	baseUrl: z.string().min(1).max(500),
	apiKey: z.string().max(500).optional(),
	defaultModel: z.string().max(160).optional(),
	allowExternalPrivateData: z.boolean().optional(),
	enabled: z.boolean().optional()
});

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = createBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid endpoint settings.');
	const db = await getDb(dev);
	try {
		const provider = await createProvider(db, who.ownerId, parsed.data);
		await audit(db, { who, action: 'provider.create', target: provider.id, result: 'ok' });
		return json({ provider }, { status: 201 });
	} catch (err) {
		if (err instanceof ProviderError) error(400, err.message);
		throw err;
	}
};

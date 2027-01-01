import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { can } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { find } from '#lib/server/search.ts';
import type { RequestHandler } from './$types';

// POST, so what was typed never ends up in an address or a server's request log.
const body = z.object({
	query: z.string().max(200),
	want: z.array(z.enum(['people', 'tasks', 'groups'])).min(1)
});

export const POST: RequestHandler = async ({ locals, request }) => {
	const user = locals.user;
	if (!user) error(401, 'Sign in first.');
	// Another website is refused for every route in the hook (`crossSite`).
	const isJson = request.headers.get('content-type')?.startsWith('application/json');
	if (!isJson) error(403, 'Not from this app.');

	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const { query, want } = parsed.data;
	const needs = { people: 'people', tasks: 'tasks', groups: 'messaging' } as const;
	if (!want.every((part) => can(user, needs[part]))) error(403, 'You do not have access to that.');

	return json(await find(await getDb(dev), user.id, query, want));
};

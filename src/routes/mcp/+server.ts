import { dev } from '$app/env';
import { error } from '@sveltejs/kit';
import { getDb } from '#lib/server/db/index.ts';
import { handleMcp } from '#lib/server/mcp/server.ts';
import type { RequestHandler } from './$types';

/**
 * The MCP endpoint, for agents only. A person's session is not accepted here: whoever signs in
 * with a cookie uses the screens. AUTH puts an agent on `locals.principal` from its token.
 */
export const POST: RequestHandler = async ({ request, locals }) => {
	const who = locals.principal;
	if (!who) error(401, 'Sign in first.');
	if (who.kind !== 'agent') error(403, 'Only agents use this address.');
	return handleMcp(request, await getDb(dev), who);
};

// Stateless: no stream to open and no session to end.
const no = () => new Response('Use POST.', { status: 405, headers: { Allow: 'POST' } });
export const GET: RequestHandler = no;
export const DELETE: RequestHandler = no;

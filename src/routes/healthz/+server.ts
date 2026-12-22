/** For the container: can this server sign people in and reach its data? Says nothing else. */
import { dev } from '$app/env';
import { sql } from 'drizzle-orm';
import { loginMode } from '#lib/server/access.ts';
import { providerReachable } from '#lib/server/oidc.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	// A dev server needs no login settings; anywhere else, missing ones mean the app is closed.
	if (loginMode(process.env, dev, '127.0.0.1') === 'closed') {
		return new Response('login not set up', { status: 503 });
	}
	try {
		const db = await getDb(dev);
		await db.execute(sql`select 1`);
	} catch (error) {
		console.error('Health check:', error);
		return new Response('database unavailable', { status: 503 });
	}
	// Still 200: restarting this server would not bring the provider back. Monitoring can read
	// the words.
	if (loginMode(process.env, dev, '127.0.0.1') === 'authentik' && !providerReachable(process.env)) {
		return new Response('ok, but the sign-in provider does not answer');
	}
	return new Response('ok');
};

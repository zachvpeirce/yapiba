/** Where Google sends the browser back after you allow access. */
import { dev } from '$app/env';
import { resolve } from '$app/paths';
import { error, redirect } from '@sveltejs/kit';
import { can } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { finishSignIn, isConfigured, tryRun } from '#lib/server/google/connection.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url, cookies }) => {
	const user = locals.user;
	if (!user || !can(user, 'people')) error(403, 'You do not have access to that.');
	const [state, verifier] = (cookies.get('google_signin') ?? '').split('.');
	cookies.delete('google_signin', { path: '/' });
	const page = resolve('/settings/contacts');

	const code = url.searchParams.get('code');
	// Cancelled on Google's screen.
	if (!code) redirect(303, page);
	// Only a sign-in this browser started.
	if (!isConfigured() || !state || url.searchParams.get('state') !== state) {
		error(400, 'That sign-in link is not valid. Start again from the Google Contacts page.');
	}

	const db = await getDb(dev);
	try {
		await finishSignIn(db, dev, user.id, {
			code,
			verifier,
			redirectUri: `${url.origin}${url.pathname}`
		});
	} catch (failure) {
		error(400, failure instanceof Error ? failure.message : 'Sign-in failed.');
	}
	await tryRun(db, dev, user.id, { preview: true });
	redirect(303, page);
};

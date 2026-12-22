import { json } from '@sveltejs/kit';
import { loginMethods } from '#lib/server/access.ts';
import { endSessionUrl, oidcSettings } from '#lib/server/oidc.ts';
import type { RequestHandler } from './$types';

/** What the sign-in screen needs to know: which provider, what to call it, where to log out. */
export const GET: RequestHandler = async () => {
	if (loginMethods().password) return json({ provider: null, password: true });
	const settings = oidcSettings(process.env);
	if (!settings.ok) return json({ provider: null }, { status: 503 });
	const { id, name } = settings.oidc;
	return json({ provider: id, name, logout: await endSessionUrl(process.env) });
};

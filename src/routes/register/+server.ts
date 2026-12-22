import { dev } from '$app/env';
import { getDb } from '#lib/server/db/index.ts';
import { registerClient } from '#lib/server/oauth.ts';
import { answer, failure, preflight } from '#lib/server/oauthHttp.ts';
import type { RequestHandler } from './$types';

/** RFC 7591 dynamic client registration. Rate limited in hooks.server.ts. */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const body = await request.json().catch(() => null);
		const client = await registerClient(await getDb(dev), body);
		return answer(
			{
				client_id: client.id,
				client_name: client.name,
				redirect_uris: client.redirectUris,
				grant_types: ['authorization_code', 'refresh_token'],
				response_types: ['code'],
				token_endpoint_auth_method: 'none'
			},
			201
		);
	} catch (err) {
		return failure(err);
	}
};
export const OPTIONS: RequestHandler = () => preflight();

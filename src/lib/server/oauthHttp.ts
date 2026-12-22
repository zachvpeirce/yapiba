/** Small helpers for the OAuth endpoints: answers in the shape RFC 6749 and 7591 ask for. */
import { OAuthError } from './oauth.ts';

/** These endpoints carry no cookie, so any website's script may call them (PKCE protects the code). */
export const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, POST, OPTIONS',
	'access-control-allow-headers': 'content-type, authorization, mcp-protocol-version',
	'access-control-max-age': '600'
};

export const preflight = () => new Response(null, { status: 204, headers: CORS });

export const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
	Response.json(body, {
		status,
		headers: { ...CORS, 'cache-control': 'no-store', pragma: 'no-cache', ...headers }
	});

export function failure(err: unknown) {
	if (err instanceof OAuthError) {
		const status = err.code === 'invalid_client' ? 401 : 400;
		return answer({ error: err.code, error_description: err.message }, status);
	}
	// Nothing else is said: an error could carry a row of someone's data.
	return answer({ error: 'server_error' }, 500);
}

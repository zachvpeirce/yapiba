import { dev } from '$app/env';
import { getDb } from '#lib/server/db/index.ts';
import { exchangeCode, OAuthError, refresh } from '#lib/server/oauth.ts';
import { answer, failure, preflight } from '#lib/server/oauthHttp.ts';
import type { RequestHandler } from './$types';

const text = (form: FormData, key: string) => {
	const v = form.get(key);
	return typeof v === 'string' ? v.slice(0, 2048) : '';
};

/** The token endpoint. Rate limited in hooks.server.ts. Never logs a code or a token. */
export const POST: RequestHandler = async ({ request }) => {
	try {
		const form = await request.formData().catch(() => null);
		if (!form) throw new OAuthError('invalid_request', 'Send a form.');
		const db = await getDb(dev);
		const grant = text(form, 'grant_type');
		if (grant === 'authorization_code')
			return answer(
				await exchangeCode(db, {
					code: text(form, 'code'),
					verifier: text(form, 'code_verifier'),
					clientId: text(form, 'client_id'),
					redirectUri: text(form, 'redirect_uri')
				})
			);
		if (grant === 'refresh_token')
			return answer(
				await refresh(db, {
					refreshToken: text(form, 'refresh_token'),
					clientId: text(form, 'client_id')
				})
			);
		throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
	} catch (err) {
		return failure(err);
	}
};
export const OPTIONS: RequestHandler = () => preflight();

/** Which OpenID Connect provider people sign in through, from the environment. */
type Env = Record<string, string | undefined>;

export type Oidc = {
	/** Part of the callback address: `<BETTER_AUTH_URL>/api/auth/callback/<id>`. */
	id: string;
	/** What the sign-in button calls it. */
	name: string;
	scopes: string[];
	pkce: boolean;
	/** Also sign out at the provider. */
	endSession: boolean;
};

// An install made when the default was "authentik" keeps its callback address, and its account,
// by setting OIDC_PROVIDER_ID=authentik.
const DEFAULT_ID = 'oidc';
const ID = /^[a-z][a-z0-9-]{0,30}$/;
const on = (value: string | undefined, otherwise: boolean) =>
	value === undefined || value === '' ? otherwise : /^(1|true|yes|on)$/i.test(value.trim());

/** Any of these set means sign-in is through a provider, and the password is off. */
export const PROVIDER_KEYS = ['OIDC_ISSUER', 'OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'];
export const usesProvider = (env: Env) => PROVIDER_KEYS.some((key) => env[key]);

/** The settings, or what is wrong with them. A bad setting closes the app, as a missing one does. */
export function oidcSettings(env: Env): { ok: true; oidc: Oidc } | { ok: false; problem: string } {
	const id = (env.OIDC_PROVIDER_ID?.trim() || DEFAULT_ID).toLowerCase();
	if (!ID.test(id))
		return { ok: false, problem: 'OIDC_PROVIDER_ID: lower-case letters, digits and "-" only' };
	// Blank, as copied from .env.example, is the same as not set.
	const scopes = (env.OIDC_SCOPES?.trim() || 'openid email profile')
		.split(/[\s,]+/)
		.filter(Boolean);
	if (!scopes.includes('openid'))
		return { ok: false, problem: 'OIDC_SCOPES must include "openid"' };
	const name =
		env.OIDC_PROVIDER_NAME?.trim() || (id === 'authentik' ? 'Authentik' : 'single sign-on');
	if (name.length > 40) return { ok: false, problem: 'OIDC_PROVIDER_NAME is over 40 characters' };
	return {
		ok: true,
		oidc: {
			id,
			name,
			scopes,
			pkce: on(env.OIDC_PKCE, true),
			endSession: on(env.OIDC_END_SESSION, false)
		}
	};
}

type Discovery = { end_session_endpoint?: string };
const KEEP_MS = 5 * 60_000;
const memory: { at: number; found?: Discovery; pending?: Promise<Discovery | null> } = { at: 0 };

/** Forget what the provider said (for tests). */
export const forgetDiscovery = () => {
	memory.at = 0;
	memory.found = undefined;
	memory.pending = undefined;
	reached = undefined;
};

/**
 * The provider's discovery document. Remembered for a few minutes, and callers who ask while
 * one request is out share it, so a public address cannot make us ask the provider over and over.
 */
function discover(env: Env, fetcher: typeof fetch, now: number): Promise<Discovery | null> {
	if (memory.found && now - memory.at < KEEP_MS) return Promise.resolve(memory.found);
	if (memory.pending) return memory.pending;
	const url = `${env.OIDC_ISSUER?.replace(/\/$/, '')}/.well-known/openid-configuration`;
	memory.pending = (async () => {
		try {
			const response = await fetcher(url, { signal: AbortSignal.timeout(3000) });
			if (!response.ok) throw new Error('not ok');
			const found = (await response.json()) as Discovery;
			Object.assign(memory, { found, at: now });
			reached = { at: now, ok: true };
			return found;
		} catch {
			reached = { at: now, ok: false };
			return null;
		} finally {
			memory.pending = undefined;
		}
	})();
	return memory.pending;
}

/** Where to send the browser to end the session at the provider, from its discovery document. */
export async function endSessionUrl(
	env: Env,
	fetcher: typeof fetch = fetch,
	now = Date.now()
): Promise<string | null> {
	const settings = oidcSettings(env);
	if (!settings.ok || !settings.oidc.endSession || !env.OIDC_ISSUER || !env.BETTER_AUTH_URL)
		return null;
	try {
		const found = await discover(env, fetcher, now);
		if (!found?.end_session_endpoint) return null;
		const url = new URL(found.end_session_endpoint);
		if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1')
			return null;
		if (env.OIDC_CLIENT_ID) url.searchParams.set('client_id', env.OIDC_CLIENT_ID);
		url.searchParams.set(
			'post_logout_redirect_uri',
			`${env.BETTER_AUTH_URL.replace(/\/$/, '')}/login`
		);
		return url.href;
	} catch {
		return null;
	}
}

let reached: { at: number; ok: boolean } | undefined;

/**
 * Did the provider answer last time? Never waits: it gives the last known answer (yes, before
 * anything is known) and refreshes in the background, so a health check that must be quick is
 * never held up by a provider that hangs.
 */
export function providerReachable(
	env: Env,
	fetcher: typeof fetch = fetch,
	now = Date.now()
): boolean {
	if (!reached || now - reached.at >= 60_000) void discover(env, fetcher, now);
	return reached?.ok ?? true;
}

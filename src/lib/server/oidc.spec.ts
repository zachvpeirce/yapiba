import { beforeEach, describe, expect, it } from 'vitest';
import { endSessionUrl, forgetDiscovery, oidcSettings, providerReachable } from './oidc.ts';

describe('oidcSettings', () => {
	it('uses the plain id when nothing is set', () => {
		expect(oidcSettings({})).toEqual({
			ok: true,
			oidc: {
				id: 'oidc',
				name: 'single sign-on',
				scopes: ['openid', 'email', 'profile'],
				pkce: true,
				endSession: false
			}
		});
	});
	it('takes any provider, with its own words', () => {
		const r = oidcSettings({
			OIDC_PROVIDER_ID: 'Keycloak',
			OIDC_PROVIDER_NAME: 'Acme SSO',
			OIDC_SCOPES: 'openid, email groups',
			OIDC_PKCE: 'false',
			OIDC_END_SESSION: '1'
		});
		expect(r).toMatchObject({
			ok: true,
			oidc: {
				id: 'keycloak',
				name: 'Acme SSO',
				scopes: ['openid', 'email', 'groups'],
				pkce: false,
				endSession: true
			}
		});
	});
	it('keeps an older setup as it was when it names its id', () => {
		expect(oidcSettings({ OIDC_PROVIDER_ID: 'authentik' })).toMatchObject({
			oidc: { id: 'authentik', name: 'Authentik' }
		});
	});
	it('takes a blank setting as not set', () => {
		expect(oidcSettings({ OIDC_SCOPES: '', OIDC_PROVIDER_ID: '' })).toMatchObject({
			ok: true,
			oidc: { id: 'oidc', scopes: ['openid', 'email', 'profile'] }
		});
	});
	it('says what is wrong rather than guessing', () => {
		expect(oidcSettings({ OIDC_PROVIDER_ID: '../x' }).ok).toBe(false);
		expect(oidcSettings({ OIDC_SCOPES: 'email profile' }).ok).toBe(false);
		expect(oidcSettings({ OIDC_PROVIDER_NAME: 'x'.repeat(41) }).ok).toBe(false);
	});
});

beforeEach(forgetDiscovery);

describe('endSessionUrl', () => {
	const env = {
		OIDC_ISSUER: 'https://sso.example/app/',
		OIDC_CLIENT_ID: 'cid',
		BETTER_AUTH_URL: 'https://yap.example',
		OIDC_END_SESSION: '1'
	};
	const answer = (body: object) => (async () => new Response(JSON.stringify(body))) as typeof fetch;
	it('is nothing unless asked for', async () => {
		expect(await endSessionUrl({ ...env, OIDC_END_SESSION: '' }, answer({}))).toBeNull();
	});
	it('builds the provider address with where to come back to', async () => {
		const url = await endSessionUrl(
			env,
			answer({ end_session_endpoint: 'https://sso.example/end/' })
		);
		expect(url).toBe(
			'https://sso.example/end/?client_id=cid&post_logout_redirect_uri=https%3A%2F%2Fyap.example%2Flogin'
		);
	});
	it('is nothing when the provider is down or offers none, or the address is not https', async () => {
		expect(
			await endSessionUrl(env, (async () => Promise.reject(new Error('down'))) as typeof fetch)
		).toBeNull();
		expect(await endSessionUrl(env, answer({}))).toBeNull();
		expect(
			await endSessionUrl(env, answer({ end_session_endpoint: 'http://sso.example/end' }))
		).toBeNull();
	});
});

describe('asking the provider', () => {
	const env = {
		OIDC_ISSUER: 'https://sso.example',
		OIDC_END_SESSION: '1',
		BETTER_AUTH_URL: 'https://yap.example'
	};
	it('remembers the answer and shares one request between callers', async () => {
		let asked = 0;
		const fetcher = (async () => {
			asked++;
			return new Response(JSON.stringify({ end_session_endpoint: 'https://sso.example/end' }));
		}) as typeof fetch;
		await Promise.all([
			endSessionUrl(env, fetcher),
			endSessionUrl(env, fetcher),
			endSessionUrl(env, fetcher)
		]);
		await endSessionUrl(env, fetcher);
		expect(asked).toBe(1);
	});
	it('never makes the health check wait for a provider that does not answer', () => {
		const never = (() => new Promise(() => {})) as unknown as typeof fetch;
		const started = Date.now();
		expect(providerReachable(env, never)).toBe(true);
		expect(Date.now() - started).toBeLessThan(50);
	});
	it('says so on a later check once the provider has been found down', async () => {
		const down = (async () => new Response('no', { status: 503 })) as typeof fetch;
		providerReachable(env, down);
		await new Promise((r) => setTimeout(r, 20));
		expect(providerReachable(env, down)).toBe(false);
	});
});

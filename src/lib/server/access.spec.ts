import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	crossSite,
	decide,
	hasScope,
	loginMethods,
	principalOf,
	requireScope,
	ROUTES,
	SCOPES,
	type Principal
} from './access.ts';

const bot: Principal = {
	kind: 'agent',
	id: 'a1',
	name: 'bot',
	ownerId: 'o1',
	scopes: ['tasks:read']
};
const everything: Principal = {
	kind: 'agent',
	id: 'a2',
	name: 'all',
	ownerId: 'o1',
	scopes: [...SCOPES]
};
const owner = principalOf({ id: 'o1', role: 'owner' });
const event = (principal: Principal | null) => ({ locals: { principal } }) as never;

describe('scopes', () => {
	it('gives an agent only what it holds, keeping write and send scopes off unless granted', () => {
		expect(hasScope(bot, 'tasks:read')).toBe(true);
		expect(hasScope(bot, 'tasks:write')).toBe(false);
		expect(hasScope(bot, 'people:read')).toBe(false);
		expect(hasScope(bot, 'people:write')).toBe(false);
		expect(hasScope(bot, 'messages:read')).toBe(false);
		expect(hasScope(bot, 'messages:send')).toBe(false);
	});
	it('gives the owner every scope', () => {
		expect(hasScope(owner, 'messages:read')).toBe(true);
		expect(hasScope(owner, 'messages:send')).toBe(true);
		expect(hasScope(owner, 'tasks:write')).toBe(true);
		expect(hasScope(owner, 'people:write')).toBe(true);
	});
	it('refuses unknown scope names', () => {
		expect(hasScope(owner, 'unknown:scope' as never)).toBe(false);
	});
	it('refuses nobody with 401 and the wrong scope with 403', () => {
		expect(() => requireScope(event(null), 'tasks:read')).toThrow(
			expect.objectContaining({ status: 401 })
		);
		expect(() => requireScope(event(bot), 'people:read')).toThrow(
			expect.objectContaining({ status: 403 })
		);
		expect(requireScope(event(bot), 'tasks:read')).toBe(bot);
	});
});

describe('route table', () => {
	const files = (dir: string): string[] =>
		readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
			e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]
		);
	const addressOf = (f: string) => {
		const a = '/' + relative('src/routes', dirname(f)).replaceAll(/\[[^\]]+\]/g, 'x');
		return a === '/.' ? '/' : a;
	};
	// Every address and method the code in src/routes can answer.
	const answered = files('src/routes').flatMap((f) => {
		const name = f.split('/').pop()!;
		const text = name.startsWith('+') ? readFileSync(f, 'utf8') : '';
		const address = addressOf(f);
		if (/^\+server\.ts$/.test(name)) {
			return [
				...text.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE)\b/g)
			].map((m) => [m[1], address] as const);
		}
		if (/^\+page\.server\.ts$/.test(name))
			return [
				['GET', address] as const,
				...(/export const actions\b/.test(text) ? [['POST', address] as const] : [])
			];
		if (/^\+page\.(svelte|ts)$/.test(name)) return [['GET', address] as const];
		return [];
	});

	it('lists every address and method in src/routes', () => {
		expect(answered.length).toBeGreaterThan(10);
		for (const [method, address] of answered) {
			expect(decide(method, address, null), `${method} ${address} is missing from ROUTES`).not.toBe(
				'unlisted'
			);
		}
	});
	it('refuses an address that is not listed', () => {
		expect(decide('GET', '/secret', owner)).toBe('unlisted');
		expect(decide('DELETE', '/api/records', owner)).toBe('unlisted');
	});
	it('keeps remote functions for a signed-in person only', () => {
		expect(decide('POST', '/_app/remote/abc/fn', null)).toBe('unauthenticated');
		expect(decide('POST', '/_app/remote/abc/fn', owner)).toBe('allow');
		expect(decide('GET', '/_app/immutable/x.js', null)).toBe('allow');
	});
	it('reads a trailing slash as the same address', () => {
		expect(decide('GET', '/messages/', owner)).toBe('allow');
		expect(decide('GET', '/', owner)).toBe('allow');
	});
	it('keeps strangers out of everything but the public routes', () => {
		expect(decide('GET', '/login', null)).toBe('allow');
		expect(decide('GET', '/readyz', null)).toBe('allow');
		expect(decide('GET', '/people/abc/messages', null)).toBe('unauthenticated');
		expect(decide('POST', '/api/messages', null)).toBe('unauthenticated');
		expect(decide('POST', '/settings/contacts', null)).toBe('unauthenticated');
	});
	it('lets the owner do the Google sync form and read messages', () => {
		expect(decide('POST', '/settings/contacts', owner)).toBe('allow');
		expect(decide('POST', '/api/messages', owner)).toBe('allow');
	});
	it('takes a token on /mcp and never a cookie', () => {
		expect(decide('POST', '/mcp', owner)).toBe('unauthenticated');
		expect(decide('POST', '/mcp', everything)).toBe('allow');
	});
	it('refuses an agent that holds every scope on every route but /mcp and the public ones', () => {
		for (const rule of ROUTES) {
			if (rule.need === 'public') continue;
			const path = rule.path.replace('/*', '/x');
			for (const method of rule.methods) {
				expect(decide(method, path, everything), `${method} ${path}`).toBe(
					rule.need === 'token' ? 'allow' : 'forbidden'
				);
			}
		}
	});
});

describe('loginMethods', () => {
	const set = { OIDC_ISSUER: 'https://sso.example', OIDC_CLIENT_ID: 'c', OIDC_CLIENT_SECRET: 's' };
	it('offers a password only when no provider is set', () => {
		expect(loginMethods({})).toEqual({ password: true });
		const oidc = { id: 'keycloak', name: 'Keycloak' };
		expect(
			loginMethods({ ...set, OIDC_PROVIDER_ID: 'keycloak', OIDC_PROVIDER_NAME: 'Keycloak' })
		).toEqual({ password: false, oidc });
	});
	it('offers nothing when the provider settings are half there or wrong', () => {
		expect(loginMethods({ OIDC_ISSUER: 'https://sso.example' })).toEqual({ password: false });
		expect(loginMethods({ OIDC_CLIENT_SECRET: 's' })).toEqual({ password: false });
		expect(loginMethods({ ...set, OIDC_PROVIDER_ID: '../x' })).toEqual({ password: false });
	});
});

describe('crossSite', () => {
	const url = new URL('https://yap.example/api/records');
	const post = (headers: Record<string, string>) => new Request(url, { method: 'POST', headers });
	it('refuses another origin or a cross-site browser request', () => {
		expect(crossSite(post({ origin: 'https://evil.example' }), url, owner)).toBe(true);
		expect(crossSite(post({ 'sec-fetch-site': 'cross-site' }), url, owner)).toBe(true);
	});
	it('lets this app, and plain reads, through', () => {
		expect(crossSite(post({ origin: 'https://yap.example' }), url, owner)).toBe(false);
		expect(
			crossSite(new Request(url, { headers: { origin: 'https://evil.example' } }), url, owner)
		).toBe(false);
	});
	it('leaves a token on /mcp and Better Auth alone', () => {
		const mcp = new URL('https://yap.example/mcp');
		expect(crossSite(post({ origin: 'https://evil.example' }), mcp, bot)).toBe(false);
		expect(crossSite(post({ origin: 'https://evil.example' }), url, bot)).toBe(true);
		const auth = new URL('https://yap.example/api/auth/sign-out');
		expect(crossSite(post({ origin: 'https://evil.example' }), auth, null)).toBe(false);
	});
});

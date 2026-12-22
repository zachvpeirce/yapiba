import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Browser, OWNER, startApp, type App } from './app.ts';

// The connector sign-in (OAuth 2.1 + PKCE) against `node build`, as claude.ai would use it:
// no cookie and no Origin header on /register and /token.
const who = { name: 'Me', email: OWNER, password: 'a long practice password' };
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'x'.repeat(60);
const challenge = createHash('sha256').update(verifier).digest('base64url');
let app: App;
let owner: Browser;

const json = (b: Browser, path: string, method: string, body?: object) =>
	b.fetch(path, {
		method,
		headers: { 'content-type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined
	});
const form = (path: string, body: Record<string, string>, extra: RequestInit = {}) =>
	fetch(app.base + path, {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams(body),
		...extra
	});
const whoami = (token: string) =>
	fetch(`${app.base}/mcp`, {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			authorization: `Bearer ${token}`
		},
		body: JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'whoami', arguments: {} }
		})
	});

beforeAll(async () => {
	app = await startApp({ OWNER_EMAIL: '' });
	owner = new Browser(app.base);
	await owner.fetch('/login/setup');
	const code = /Setup code for the sign-in page: (\S+)/.exec(app.log())![1];
	await json(owner, '/login/setup', 'POST', { ...who, code });
	await json(owner, '/api/auth/sign-in/email', 'POST', who);
});
afterAll(() => app?.stop());

describe('connector sign-in', () => {
	it('answers a stranger at /mcp with 401 JSON that says where to sign in', async () => {
		const r = await fetch(`${app.base}/mcp`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}',
			redirect: 'manual'
		});
		expect(r.status).toBe(401);
		expect(r.headers.get('content-type')).toContain('application/json');
		expect(r.headers.get('www-authenticate')).toBe(
			`Bearer resource_metadata="${app.base}/.well-known/oauth-protected-resource/mcp"`
		);
		const bad = await whoami('cm_notatoken');
		expect(bad.status).toBe(401);
		expect(bad.headers.get('www-authenticate')).toContain('error="invalid_token"');
	});

	it('publishes both metadata documents without signing in', async () => {
		for (const path of [
			'/.well-known/oauth-protected-resource',
			'/.well-known/oauth-protected-resource/mcp'
		])
			expect(await (await fetch(app.base + path)).json()).toMatchObject({
				resource: `${app.base}/mcp`,
				authorization_servers: [app.base]
			});
		expect(
			await (await fetch(`${app.base}/.well-known/oauth-authorization-server`)).json()
		).toMatchObject({
			authorization_endpoint: `${app.base}/authorize`,
			token_endpoint: `${app.base}/token`,
			registration_endpoint: `${app.base}/register`,
			code_challenge_methods_supported: ['S256']
		});
	});

	it('runs the whole flow and ends with the chosen agent and only its scopes', async () => {
		const made = await (
			await json(owner, '/api/agents', 'POST', { name: 'Duet', scopes: ['tasks:read'] })
		).json();
		await json(owner, '/api/agents', 'POST', { name: 'Sender', scopes: ['messages:send'] });

		const registered = await fetch(`${app.base}/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CLAUDE] })
		});
		expect(registered.status).toBe(201);
		const client = (await registered.json()) as { client_id: string };
		const evil = await fetch(`${app.base}/register`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ redirect_uris: ['https://evil.example/cb'] })
		});
		expect(evil.status).toBe(400);

		const query = new URLSearchParams({
			client_id: client.client_id,
			redirect_uri: CLAUDE,
			response_type: 'code',
			code_challenge: challenge,
			code_challenge_method: 'S256',
			state: 'xyz',
			resource: `${app.base}/mcp`
		}).toString();
		// A stranger is sent to sign in and brought back.
		const stranger = await new Browser(app.base).fetch(`/authorize?${query}`);
		expect(stranger.status).toBe(303);
		expect(stranger.headers.get('location')).toBe(
			`/login?next=${encodeURIComponent('/authorize?' + query)}`
		);

		const page = await owner.fetch(`/authorize?${query}`);
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('Duet');
		expect(html).toContain('tasks:read');
		expect(page.headers.get('content-security-policy')).toContain('https://claude.ai');

		const approved = await owner.fetch('/authorize', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ q: query, agent: made.id, decision: 'approve' })
		});
		expect(approved.status).toBe(303);
		const back = new URL(approved.headers.get('location')!);
		expect(back.origin + back.pathname).toBe(CLAUDE);
		expect(back.searchParams.get('state')).toBe('xyz');
		const code = back.searchParams.get('code')!;

		const wrong = await form('/token', {
			grant_type: 'authorization_code',
			code,
			code_verifier: 'y'.repeat(60),
			client_id: client.client_id,
			redirect_uri: CLAUDE
		});
		expect(wrong.status).toBe(400);
		// That attempt used the code up.
		const again = await form('/token', {
			grant_type: 'authorization_code',
			code,
			code_verifier: verifier,
			client_id: client.client_id,
			redirect_uri: CLAUDE
		});
		expect(again.status).toBe(400);

		const second = await owner.fetch('/authorize', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ q: query, agent: made.id, decision: 'approve' })
		});
		const code2 = new URL(second.headers.get('location')!).searchParams.get('code')!;
		const token = await form('/token', {
			grant_type: 'authorization_code',
			code: code2,
			code_verifier: verifier,
			client_id: client.client_id,
			redirect_uri: CLAUDE
		});
		expect(token.status).toBe(200);
		const tokens = (await token.json()) as {
			access_token: string;
			refresh_token: string;
			scope: string;
		};
		expect(tokens.scope).toBe('tasks:read');

		const called = await whoami(tokens.access_token);
		expect(called.status).toBe(200);
		const text = await called.text();
		expect(text).toContain('Duet');
		expect(text).toContain('tasks:read');
		expect(text).not.toContain('messages:send');

		const renewed = await form('/token', {
			grant_type: 'refresh_token',
			refresh_token: tokens.refresh_token,
			client_id: client.client_id
		});
		expect(renewed.status).toBe(200);
		const next = (await renewed.json()) as { access_token: string };
		expect((await whoami(next.access_token)).status).toBe(200);
		expect((await whoami(tokens.access_token)).status).toBe(401);

		// Removing the agent ends the connection.
		await owner.fetch(`/api/agents/${made.id}`, { method: 'DELETE' });
		expect((await whoami(next.access_token)).status).toBe(401);
	});

	it('does not let a pasted agent token reach the owner pages, nor an agent approve', async () => {
		const made = await (
			await json(owner, '/api/agents', 'POST', { name: 'Tok', scopes: [] })
		).json();
		const { token } = await (
			await json(owner, `/api/agents/${made.id}/tokens`, 'POST', { days: 1 })
		).json();
		const r = await fetch(`${app.base}/authorize?x=1`, {
			headers: { authorization: `Bearer ${token}` },
			redirect: 'manual'
		});
		expect(r.status).toBe(303);
		// The old kind of token still works on /mcp.
		expect((await whoami(token)).status).toBe(200);
	});

	it('limits /register and /token from one address', async () => {
		let last = 0;
		for (let i = 0; i < 40; i++) {
			last = (await form('/token', { grant_type: 'nope' })).status;
			if (last === 429) break;
		}
		expect(last).toBe(429);
	});
});

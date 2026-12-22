import { createHash } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { hasScope } from './access.ts';
import { createAgent, removeAgent, updateAgent } from './agents.ts';
import { openDb, type Db } from './db/index.ts';
import {
	approve,
	checkOAuthToken,
	exchangeCode,
	listGrants,
	OAuthError,
	readAuthorize,
	redirectAllowed,
	refresh,
	registerClient,
	revokeGrant,
	type AuthorizeRequest
} from './oauth.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-20T12:00:00Z');
const RESOURCE = 'https://yap.example/mcp';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const verifier = 'v'.repeat(50);
const challenge = createHash('sha256').update(verifier).digest('base64url');
let db: Db;
beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: 'o1', name: 'o1', email: 'o1@example.com' });
});

async function connect(scopes: string[], redirect = CLAUDE) {
	const agentId = await createAgent(db, 'o1', { name: 'Duet', scopes });
	const client = await registerClient(db, { client_name: 'Claude', redirect_uris: [redirect] });
	const params = new URLSearchParams({
		client_id: client.id,
		redirect_uri: redirect,
		response_type: 'code',
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state: 'abc',
		resource: RESOURCE
	});
	const read = await readAuthorize(db, params, RESOURCE);
	if (!read.ok) throw new Error('not ok');
	const request: AuthorizeRequest = read.request;
	const code = (await approve(db, 'o1', agentId, request, NOW))!;
	return { agentId, client, request, code };
}

it('allows only Claude callbacks and this computer', () => {
	expect(redirectAllowed(CLAUDE, {})).toBe(true);
	expect(redirectAllowed('https://claude.com/api/mcp/auth_callback', {})).toBe(true);
	expect(redirectAllowed('http://localhost:6274/oauth/callback', {})).toBe(true);
	expect(redirectAllowed('http://127.0.0.1:3000/cb', {})).toBe(true);
	expect(redirectAllowed('https://evil.example/cb', {})).toBe(false);
	expect(redirectAllowed('http://claude.ai/api/mcp/auth_callback', {})).toBe(false);
	expect(redirectAllowed('https://claude.ai/api/mcp/auth_callback#x', {})).toBe(false);
	expect(
		redirectAllowed('https://x.example/cb', { YAP_OAUTH_REDIRECTS: 'https://x.example/cb' })
	).toBe(true);
});

it('refuses a client that asks for a secret or an odd redirect', async () => {
	await expect(
		registerClient(db, { redirect_uris: ['https://evil.example/'] })
	).rejects.toBeInstanceOf(OAuthError);
	await expect(
		registerClient(db, {
			redirect_uris: [CLAUDE],
			token_endpoint_auth_method: 'client_secret_post'
		})
	).rejects.toBeInstanceOf(OAuthError);
	await expect(registerClient(db, null)).rejects.toBeInstanceOf(OAuthError);
});

it('runs code, PKCE, token, refresh and carries exactly the agent scopes', async () => {
	const { agentId, client, request, code } = await connect(['tasks:read', 'people:read']);
	const bad = {
		code,
		verifier: 'w'.repeat(50),
		clientId: client.id,
		redirectUri: request.redirectUri
	};
	await expect(exchangeCode(db, bad, NOW)).rejects.toBeInstanceOf(OAuthError);
	// A wrong verifier burns the code.
	const ok = { ...bad, verifier };
	await expect(exchangeCode(db, ok, NOW)).rejects.toBeInstanceOf(OAuthError);

	const second = (await approve(db, 'o1', agentId, request, NOW))!;
	const tokens = await exchangeCode(db, { ...ok, code: second }, NOW);
	expect(tokens.scope).toBe('people:read tasks:read');
	const check = await checkOAuthToken(db, tokens.access_token, NOW);
	expect(check.ok).toBe(true);
	if (check.ok) {
		expect(check.principal).toMatchObject({ kind: 'agent', id: agentId, name: 'Duet' });
		expect(hasScope(check.principal, 'tasks:read')).toBe(true);
		expect(hasScope(check.principal, 'messages:send')).toBe(false);
	}
	// A code works once.
	await expect(exchangeCode(db, { ...ok, code: second }, NOW)).rejects.toBeInstanceOf(OAuthError);

	const later = new Date(NOW.getTime() + 2 * 3600_000);
	expect(await checkOAuthToken(db, tokens.access_token, later)).toMatchObject({
		ok: false,
		reason: 'expired'
	});
	const renewed = await refresh(
		db,
		{ refreshToken: tokens.refresh_token, clientId: client.id },
		later
	);
	expect((await checkOAuthToken(db, renewed.access_token, later)).ok).toBe(true);
	// The old access token went with the old refresh token.
	expect((await checkOAuthToken(db, tokens.access_token, NOW)).ok).toBe(false);
	// A refresh token used twice ends the whole connection.
	await expect(
		refresh(db, { refreshToken: tokens.refresh_token, clientId: client.id }, later)
	).rejects.toBeInstanceOf(OAuthError);
	expect((await checkOAuthToken(db, renewed.access_token, later)).ok).toBe(false);
});

it('never gives more than the agent holds now, and none after it is off or removed', async () => {
	const { agentId, client, request, code } = await connect(['tasks:read', 'messages:send']);
	const t = await exchangeCode(
		db,
		{ code, verifier, clientId: client.id, redirectUri: request.redirectUri },
		NOW
	);
	await updateAgent(db, 'o1', agentId, { scopes: ['tasks:read'] });
	const narrowed = await checkOAuthToken(db, t.access_token, NOW);
	expect(narrowed.ok && narrowed.principal.scopes).toEqual(['tasks:read']);
	// Adding scopes later does not widen an earlier approval.
	await updateAgent(db, 'o1', agentId, { scopes: ['tasks:read', 'messages:send', 'people:write'] });
	const widened = await checkOAuthToken(db, t.access_token, NOW);
	expect(widened.ok && widened.principal.scopes).toEqual(['tasks:read', 'messages:send']);
	await updateAgent(db, 'o1', agentId, { enabled: false });
	expect(await checkOAuthToken(db, t.access_token, NOW)).toMatchObject({
		ok: false,
		reason: 'off'
	});
	await updateAgent(db, 'o1', agentId, { enabled: true });
	expect((await checkOAuthToken(db, t.access_token, NOW)).ok).toBe(true);
	await removeAgent(db, 'o1', agentId);
	expect(await checkOAuthToken(db, t.access_token, NOW)).toMatchObject({ ok: false });
	expect(await checkOAuthToken(db, t.refresh_token, NOW)).toMatchObject({ ok: false });
});

it('does not approve a switched-off agent, and revoking a connection stops its tokens', async () => {
	const off = await createAgent(db, 'o1', { name: 'Off', scopes: [] });
	await updateAgent(db, 'o1', off, { enabled: false });
	const { client, request, code, agentId } = await connect(['tasks:read']);
	expect(await approve(db, 'o1', off, request, NOW)).toBeNull();
	const t = await exchangeCode(
		db,
		{ code, verifier, clientId: client.id, redirectUri: request.redirectUri },
		NOW
	);
	const [grant] = (await listGrants(db, 'o1')).filter((g) => g.agentId === agentId);
	expect(await revokeGrant(db, 'o1', grant.id, NOW)).toBe(true);
	expect(await checkOAuthToken(db, t.access_token, NOW)).toMatchObject({ ok: false });
	await expect(
		refresh(db, { refreshToken: t.refresh_token, clientId: client.id }, NOW)
	).rejects.toBeInstanceOf(OAuthError);
});

it('sends a wrong redirect nowhere, and checks the resource and PKCE', async () => {
	const client = await registerClient(db, { redirect_uris: [CLAUDE] });
	const base = {
		client_id: client.id,
		redirect_uri: CLAUDE,
		response_type: 'code',
		code_challenge: challenge,
		code_challenge_method: 'S256'
	};
	const ask = (extra: Record<string, string>, drop: string[] = []) => {
		const p = new URLSearchParams({ ...base, ...extra });
		for (const d of drop) p.delete(d);
		return readAuthorize(db, p, RESOURCE);
	};
	expect(await ask({ redirect_uri: 'https://evil.example/cb' })).toMatchObject({
		ok: false,
		fatal: true
	});
	expect(await ask({ client_id: 'nope' })).toMatchObject({ ok: false, fatal: true });
	expect(await ask({ code_challenge_method: 'plain' })).toMatchObject({ ok: false, fatal: false });
	expect(await ask({}, ['code_challenge'])).toMatchObject({ ok: false, fatal: false });
	expect(await ask({ resource: 'https://other.example/mcp' })).toMatchObject({
		ok: false,
		fatal: false
	});
	expect((await ask({ resource: RESOURCE + '/' })).ok).toBe(true);
});

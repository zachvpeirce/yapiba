/**
 * Sign-in for connectors that cannot send a header of their own (claude.ai): OAuth 2.1 with PKCE
 * (S256), dynamic client registration and refresh tokens, as the MCP authorization spec asks.
 *
 * The owner approves a connection as one of their agents. The grant keeps the agent's scopes as
 * they were then; a call gets the overlap of that and the agent's scopes now, so a token never
 * holds more than either. Codes and tokens are kept as hashes and are never logged.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { SCOPES, type Principal, type Scope } from './access.ts';
import type { Db } from './db/index.ts';
import { agent, oauthClient, oauthCode, oauthGrant, oauthToken } from './db/schema.ts';

export const ACCESS_START = 'cmo_';
const REFRESH_START = 'cmr_';
export const ACCESS_TTL_MS = 60 * 60_000;
export const REFRESH_TTL_MS = 30 * 86_400_000;
const CODE_TTL_MS = 60_000;
const MAX_CLIENTS = 200;

const hashOf = (value: string) => createHash('sha256').update(value).digest('hex');
const known = (scopes: readonly string[]): Scope[] => SCOPES.filter((s) => scopes.includes(s));
const secret = (start: string) => start + randomBytes(32).toString('base64url');

export class OAuthError extends Error {
	constructor(
		readonly code:
			| 'invalid_request'
			| 'invalid_client'
			| 'invalid_grant'
			| 'invalid_client_metadata'
			| 'invalid_redirect_uri'
			| 'unsupported_grant_type',
		message: string
	) {
		super(message);
	}
}

/** Where a connector may be sent back to: Claude's own callbacks and this computer, plus any extra. */
const FIXED_REDIRECTS = [
	'https://claude.ai/api/mcp/auth_callback',
	'https://claude.com/api/mcp/auth_callback'
];

export function redirectAllowed(
	uri: string,
	env: Record<string, string | undefined> = process.env
): boolean {
	let url: URL;
	try {
		url = new URL(uri);
	} catch {
		return false;
	}
	if (url.hash || url.username || url.password) return false;
	const extra = (env.YAP_OAUTH_REDIRECTS ?? '')
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	if ([...FIXED_REDIRECTS, ...extra].includes(uri)) return true;
	// A program on the same computer (Claude Code, MCP Inspector) listens on a port it picks.
	const host = url.hostname.replace(/^\[|\]$/g, '');
	return url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(host);
}

export type Client = { id: string; name: string; redirectUris: string[] };

/** RFC 7591. Public clients only (no secret): PKCE protects the code. */
export async function registerClient(db: Db, input: unknown, env = process.env): Promise<Client> {
	const body = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
	const uris = body.redirect_uris;
	if (
		!Array.isArray(uris) ||
		!uris.length ||
		uris.length > 5 ||
		uris.some((u) => typeof u !== 'string')
	)
		throw new OAuthError('invalid_redirect_uri', 'Give one to five redirect addresses.');
	if (!(uris as string[]).every((u) => redirectAllowed(u, env)))
		throw new OAuthError('invalid_redirect_uri', 'That redirect address is not allowed here.');
	const method = body.token_endpoint_auth_method;
	if (method !== undefined && method !== 'none')
		throw new OAuthError('invalid_client_metadata', 'Only public clients (none) are supported.');
	// The name is shown on the consent page: keep it short and plain.
	const raw = typeof body.client_name === 'string' ? body.client_name : '';
	const name =
		raw
			.replace(/[^\p{L}\p{N} ._'-]/gu, '')
			.trim()
			.slice(0, 60) || 'An application';

	const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(oauthClient);
	if (n >= MAX_CLIENTS) {
		// Make room by dropping the oldest clients nobody was ever approved for.
		const used = (await db.select({ id: oauthGrant.clientId }).from(oauthGrant)).map((g) => g.id);
		const old = await db
			.select({ id: oauthClient.id })
			.from(oauthClient)
			.orderBy(asc(oauthClient.createdAt));
		const drop = old
			.filter((c) => !used.includes(c.id))
			.slice(0, 20)
			.map((c) => c.id);
		if (!drop.length) throw new OAuthError('invalid_client_metadata', 'Too many clients.');
		await db.delete(oauthClient).where(inArray(oauthClient.id, drop));
	}
	const client = { id: crypto.randomUUID(), name, redirectUris: uris as string[] };
	await db.insert(oauthClient).values({ id: client.id, name, redirectUris: client.redirectUris });
	return client;
}

export async function findClient(db: Db, id: string): Promise<Client | null> {
	if (!id || id.length > 100) return null;
	const [row] = await db.select().from(oauthClient).where(eq(oauthClient.id, id));
	return row ? { id: row.id, name: row.name, redirectUris: row.redirectUris } : null;
}

export type AuthorizeRequest = {
	client: Client;
	redirectUri: string;
	challenge: string;
	state: string | null;
};

/**
 * What /authorize was asked for. A wrong client or redirect address is never answered by sending
 * the browser back (`fatal`); anything else is `{ redirect: true }` so it goes to the client.
 */
export async function readAuthorize(
	db: Db,
	params: URLSearchParams,
	resource: string
): Promise<
	| { ok: true; request: AuthorizeRequest }
	| { ok: false; fatal: true; message: string }
	| {
			ok: false;
			fatal: false;
			redirectUri: string;
			state: string | null;
			error: string;
			message: string;
	  }
> {
	const client = await findClient(db, params.get('client_id') ?? '');
	if (!client) return { ok: false, fatal: true, message: 'This application is not registered.' };
	const redirectUri = params.get('redirect_uri') ?? '';
	if (!client.redirectUris.includes(redirectUri))
		return { ok: false, fatal: true, message: 'That return address was not registered.' };
	const state = params.get('state');
	const back = (error: string, message: string) =>
		({ ok: false, fatal: false, redirectUri, state, error, message }) as const;
	if (params.get('response_type') !== 'code')
		return back('unsupported_response_type', 'Only the code flow is supported.');
	const challenge = params.get('code_challenge') ?? '';
	if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge) || params.get('code_challenge_method') !== 'S256')
		return back('invalid_request', 'PKCE with S256 is required.');
	// RFC 8707: a token is for one server. If a resource is named it must be this one.
	const named = params.get('resource');
	if (named && named.replace(/\/$/, '') !== resource)
		return back('invalid_target', 'That resource is not this server.');
	return { ok: true, request: { client, redirectUri, challenge, state } };
}

/** The owner said yes: the agent's scopes as they are now go with the code. */
export async function approve(
	db: Db,
	ownerId: string,
	agentId: string,
	request: AuthorizeRequest,
	now = new Date()
): Promise<string | null> {
	const [chosen] = await db
		.select()
		.from(agent)
		.where(and(eq(agent.ownerId, ownerId), eq(agent.id, agentId), eq(agent.enabled, true)));
	if (!chosen) return null;
	const grantId = crypto.randomUUID();
	await db.insert(oauthGrant).values({
		id: grantId,
		ownerId,
		agentId,
		clientId: request.client.id,
		scopes: known(chosen.scopes)
	});
	const code = secret('cmc_');
	await db.insert(oauthCode).values({
		hash: hashOf(code),
		grantId,
		clientId: request.client.id,
		redirectUri: request.redirectUri,
		challenge: request.challenge,
		expiresAt: new Date(now.getTime() + CODE_TTL_MS)
	});
	return code;
}

export type TokenAnswer = {
	access_token: string;
	token_type: 'Bearer';
	expires_in: number;
	refresh_token: string;
	scope: string;
};

async function mint(db: Db, grantId: string, scopes: string[], now: Date): Promise<TokenAnswer> {
	const access = secret(ACCESS_START);
	const refresh = secret(REFRESH_START);
	await db.insert(oauthToken).values([
		{
			hash: hashOf(access),
			grantId,
			kind: 'access',
			expiresAt: new Date(now.getTime() + ACCESS_TTL_MS)
		},
		{
			hash: hashOf(refresh),
			grantId,
			kind: 'refresh',
			expiresAt: new Date(now.getTime() + REFRESH_TTL_MS)
		}
	]);
	return {
		access_token: access,
		token_type: 'Bearer',
		expires_in: ACCESS_TTL_MS / 1000,
		refresh_token: refresh,
		scope: scopes.join(' ')
	};
}

const sameText = (a: string, b: string) => {
	const x = Buffer.from(a);
	const y = Buffer.from(b);
	return x.length === y.length && timingSafeEqual(x, y);
};

async function endGrant(db: Db, grantId: string, now: Date) {
	await db.update(oauthGrant).set({ revokedAt: now }).where(eq(oauthGrant.id, grantId));
	await db.delete(oauthToken).where(eq(oauthToken.grantId, grantId));
}

export async function exchangeCode(
	db: Db,
	input: { code: string; verifier: string; clientId: string; redirectUri: string },
	now = new Date()
): Promise<TokenAnswer> {
	const bad = new OAuthError('invalid_grant', 'That code does not work.');
	if (!input.code.startsWith('cmc_')) throw bad;
	// Deleting it first makes a code single use, even for two requests at once.
	const [row] = await db
		.delete(oauthCode)
		.where(eq(oauthCode.hash, hashOf(input.code)))
		.returning();
	if (!row) throw bad;
	const [grant] = await db.select().from(oauthGrant).where(eq(oauthGrant.id, row.grantId));
	if (!grant || grant.revokedAt) throw bad;
	if (row.expiresAt <= now) throw bad;
	if (row.clientId !== input.clientId || row.redirectUri !== input.redirectUri) {
		await endGrant(db, grant.id, now);
		throw bad;
	}
	const proof = createHash('sha256').update(input.verifier).digest('base64url');
	if (!/^[A-Za-z0-9._~-]{43,128}$/.test(input.verifier) || !sameText(proof, row.challenge)) {
		await endGrant(db, grant.id, now);
		throw bad;
	}
	return mint(db, grant.id, grant.scopes, now);
}

export async function refresh(
	db: Db,
	input: { refreshToken: string; clientId: string },
	now = new Date()
): Promise<TokenAnswer> {
	const bad = new OAuthError('invalid_grant', 'That refresh token does not work.');
	if (!input.refreshToken.startsWith(REFRESH_START)) throw bad;
	const [row] = await db
		.select({ token: oauthToken, grant: oauthGrant })
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.where(and(eq(oauthToken.hash, hashOf(input.refreshToken)), eq(oauthToken.kind, 'refresh')));
	if (!row || row.grant.revokedAt || row.grant.clientId !== input.clientId) throw bad;
	// A refresh token that was already used has been copied: end the whole connection.
	if (row.token.usedAt) {
		await endGrant(db, row.grant.id, now);
		throw bad;
	}
	if (row.token.expiresAt <= now) throw bad;
	const claimed = await db
		.update(oauthToken)
		.set({ usedAt: now })
		.where(and(eq(oauthToken.hash, row.token.hash), isNull(oauthToken.usedAt)))
		.returning({ hash: oauthToken.hash });
	if (!claimed.length) throw bad;
	// Old access tokens of this grant go with it.
	await db
		.delete(oauthToken)
		.where(and(eq(oauthToken.grantId, row.grant.id), eq(oauthToken.kind, 'access')));
	return mint(db, row.grant.id, row.grant.scopes, now);
}

export type OAuthCheck =
	| { ok: true; principal: Extract<Principal, { kind: 'agent' }> }
	| {
			ok: false;
			reason: 'unknown' | 'revoked' | 'expired' | 'off';
			ownerId?: string;
			agentId?: string;
	  };

const TOUCH_EVERY_MS = 60_000;

/** Is this OAuth access token good right now? Turns it into the agent it was approved as. */
export async function checkOAuthToken(
	db: Db,
	bearer: string,
	now = new Date()
): Promise<OAuthCheck> {
	if (!bearer.startsWith(ACCESS_START)) return { ok: false, reason: 'unknown' };
	const [row] = await db
		.select({ token: oauthToken, grant: oauthGrant, agent })
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.innerJoin(agent, and(eq(agent.ownerId, oauthGrant.ownerId), eq(agent.id, oauthGrant.agentId)))
		.where(and(eq(oauthToken.hash, hashOf(bearer)), eq(oauthToken.kind, 'access')));
	if (!row) return { ok: false, reason: 'unknown' };
	const who = { ownerId: row.grant.ownerId, agentId: row.agent.id };
	if (row.grant.revokedAt) return { ok: false, reason: 'revoked', ...who };
	if (row.token.expiresAt <= now) return { ok: false, reason: 'expired', ...who };
	if (!row.agent.enabled) return { ok: false, reason: 'off', ...who };
	if (!row.grant.lastUsedAt || now.getTime() - row.grant.lastUsedAt.getTime() > TOUCH_EVERY_MS)
		await db.update(oauthGrant).set({ lastUsedAt: now }).where(eq(oauthGrant.id, row.grant.id));
	// Never more than was approved, and never more than the agent holds now.
	const current = known(row.agent.scopes);
	return {
		ok: true,
		principal: {
			kind: 'agent',
			id: row.agent.id,
			name: row.agent.name,
			ownerId: row.agent.ownerId,
			scopes: known(row.grant.scopes).filter((s) => current.includes(s))
		}
	};
}

/** What the owner sees under an agent. */
export async function listGrants(db: Db, ownerId: string) {
	const rows = await db
		.select({ grant: oauthGrant, client: oauthClient.name })
		.from(oauthGrant)
		.leftJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
		.where(and(eq(oauthGrant.ownerId, ownerId), isNull(oauthGrant.revokedAt)));
	return rows.map(({ grant, client }) => ({
		id: grant.id,
		agentId: grant.agentId,
		client: client ?? 'An application',
		createdAt: grant.createdAt,
		lastUsedAt: grant.lastUsedAt
	}));
}

export async function revokeGrant(db: Db, ownerId: string, grantId: string, now = new Date()) {
	const rows = await db
		.update(oauthGrant)
		.set({ revokedAt: now })
		.where(
			and(eq(oauthGrant.ownerId, ownerId), eq(oauthGrant.id, grantId), isNull(oauthGrant.revokedAt))
		)
		.returning({ id: oauthGrant.id });
	if (rows.length) await db.delete(oauthToken).where(eq(oauthToken.grantId, grantId));
	return rows.length > 0;
}

/** An agent removed ends every connection made as it. (Switching it off already refuses them.) */
export async function dropGrantsOf(db: Db, ownerId: string, agentId: string) {
	const ids = (
		await db
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.where(and(eq(oauthGrant.ownerId, ownerId), eq(oauthGrant.agentId, agentId)))
	).map((g) => g.id);
	if (!ids.length) return;
	await db.delete(oauthToken).where(inArray(oauthToken.grantId, ids));
	await db.delete(oauthCode).where(inArray(oauthCode.grantId, ids));
	await db.delete(oauthGrant).where(inArray(oauthGrant.id, ids));
}

/** Expired codes and tokens, and ended grants. Called now and then; never needed for safety. */
export async function pruneOAuth(db: Db, now = new Date()) {
	await db.execute(sql`delete from oauth_code where expires_at < ${now}`);
	await db.execute(sql`delete from oauth_token where expires_at < ${now}`);
}

// --- What the server tells clients about itself ---------------------------------------------

/** The address this app is reached at: the sign-in address if set, else the request's. */
export function originOf(url: URL, env: Record<string, string | undefined> = process.env) {
	try {
		if (env.BETTER_AUTH_URL) return new URL(env.BETTER_AUTH_URL).origin;
	} catch {
		// fall through
	}
	return url.origin;
}

export const resourceMetadata = (origin: string) => ({
	resource: `${origin}/mcp`,
	authorization_servers: [origin],
	bearer_methods_supported: ['header'],
	scopes_supported: [...SCOPES]
});

export const serverMetadata = (origin: string) => ({
	issuer: origin,
	authorization_endpoint: `${origin}/authorize`,
	token_endpoint: `${origin}/token`,
	registration_endpoint: `${origin}/register`,
	response_types_supported: ['code'],
	grant_types_supported: ['authorization_code', 'refresh_token'],
	code_challenge_methods_supported: ['S256'],
	token_endpoint_auth_methods_supported: ['none'],
	scopes_supported: [...SCOPES]
});

export const challengeHeader = (origin: string, error?: 'invalid_token') =>
	`Bearer${error ? ' error="invalid_token",' : ''} resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`;

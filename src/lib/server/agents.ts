/** Agents that may call the app, and the tokens they use. Only the owner manages them. */
import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { SCOPES, type Principal, type Scope } from './access.ts';
import type { Db } from './db/index.ts';
import { dropGrantsOf } from './oauth.ts';
import { agent, agentToken } from './db/schema.ts';
import { listLocalAgents } from './local-agents/store.ts';

const TOKEN_START = 'cm_';
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');
const known = (scopes: readonly string[]): Scope[] =>
	SCOPES.filter((scope) => scopes.includes(scope));

/** Words an agent's name may have, so it reads safely on the screen and in the log. */
const NAME = /^[\p{L}\p{N} ._'-]{1,60}$/u;

export class Refused extends Error {}

export async function createAgent(
	db: Db,
	ownerId: string,
	input: { name: string; scopes: string[] }
) {
	const name = input.name.trim();
	if (!NAME.test(name)) throw new Refused('Give the agent a short name.');
	// Anything that is not a scope this app knows is dropped.
	const scopes = known(input.scopes);
	const id = crypto.randomUUID();
	await db.insert(agent).values({ ownerId, id, name, scopes });
	return id;
}

export async function listAgents(db: Db, ownerId: string) {
	const agents = await db.select().from(agent).where(eq(agent.ownerId, ownerId));
	const tokens = await db.select().from(agentToken).where(eq(agentToken.ownerId, ownerId));
	return agents.map((a) => ({
		id: a.id,
		name: a.name,
		enabled: a.enabled,
		scopes: known(a.scopes),
		tokens: tokens
			.filter((t) => t.agentId === a.id)
			.map((t) => ({
				id: t.id,
				prefix: t.prefix,
				createdAt: t.createdAt,
				expiresAt: t.expiresAt,
				lastUsedAt: t.lastUsedAt,
				revokedAt: t.revokedAt
			}))
	}));
}

export async function updateAgent(
	db: Db,
	ownerId: string,
	id: string,
	change: { enabled?: boolean; scopes?: string[] }
) {
	const set: Partial<typeof agent.$inferInsert> = { updatedAt: new Date() };
	if (change.enabled !== undefined) set.enabled = change.enabled;
	if (change.scopes) set.scopes = known(change.scopes);
	const rows = await db
		.update(agent)
		.set(set)
		.where(and(eq(agent.ownerId, ownerId), eq(agent.id, id)))
		.returning({ id: agent.id });
	return rows.length > 0;
}

export async function removeAgent(db: Db, ownerId: string, id: string) {
	// Connections made through OAuth go with it.
	await dropGrantsOf(db, ownerId, id);
	await db
		.delete(agentToken)
		.where(and(eq(agentToken.ownerId, ownerId), eq(agentToken.agentId, id)));
	const rows = await db
		.delete(agent)
		.where(and(eq(agent.ownerId, ownerId), eq(agent.id, id)))
		.returning({ id: agent.id });
	return rows.length > 0;
}

/** The token is returned once, here, and never stored: only its hash is. */
export async function issueToken(
	db: Db,
	ownerId: string,
	agentId: string,
	days: number | null,
	now = new Date()
) {
	const [owned] = await db
		.select({ id: agent.id })
		.from(agent)
		.where(and(eq(agent.ownerId, ownerId), eq(agent.id, agentId)));
	if (!owned) return null;
	const token = TOKEN_START + randomBytes(32).toString('base64url');
	await db.insert(agentToken).values({
		hash: hashOf(token),
		ownerId,
		id: crypto.randomUUID(),
		agentId,
		prefix: token.slice(0, TOKEN_START.length + 6),
		expiresAt: days ? new Date(now.getTime() + days * 86_400_000) : null
	});
	return token;
}

export async function revokeToken(
	db: Db,
	ownerId: string,
	agentId: string,
	tokenId: string,
	now = new Date()
) {
	const rows = await db
		.update(agentToken)
		.set({ revokedAt: now })
		.where(
			and(
				eq(agentToken.ownerId, ownerId),
				eq(agentToken.agentId, agentId),
				eq(agentToken.id, tokenId),
				isNull(agentToken.revokedAt)
			)
		)
		.returning({ id: agentToken.id });
	return rows.length > 0;
}

export type TokenCheck =
	| { ok: true; principal: Extract<Principal, { kind: 'agent' }> }
	| {
			ok: false;
			reason: 'unknown' | 'revoked' | 'expired' | 'off';
			ownerId?: string;
			agentId?: string;
	  };

const TOUCH_EVERY_MS = 60_000;

/** Is this bearer token good right now? Turns an agent's token into who it is. */
export async function checkToken(db: Db, bearer: string, now = new Date()): Promise<TokenCheck> {
	if (!bearer.startsWith(TOKEN_START)) return { ok: false, reason: 'unknown' };
	const [row] = await db
		.select({ token: agentToken, agent })
		.from(agentToken)
		.innerJoin(agent, and(eq(agent.ownerId, agentToken.ownerId), eq(agent.id, agentToken.agentId)))
		.where(eq(agentToken.hash, hashOf(bearer)));
	if (!row) return { ok: false, reason: 'unknown' };
	const who = { ownerId: row.token.ownerId, agentId: row.agent.id };
	if (row.token.revokedAt) return { ok: false, reason: 'revoked', ...who };
	if (row.token.expiresAt && row.token.expiresAt <= now)
		return { ok: false, reason: 'expired', ...who };
	if (!row.agent.enabled) return { ok: false, reason: 'off', ...who };
	if (!row.token.lastUsedAt || now.getTime() - row.token.lastUsedAt.getTime() > TOUCH_EVERY_MS) {
		await db.update(agentToken).set({ lastUsedAt: now }).where(eq(agentToken.hash, row.token.hash));
	}
	return {
		ok: true,
		principal: {
			kind: 'agent',
			id: row.agent.id,
			name: row.agent.name,
			ownerId: row.agent.ownerId,
			scopes: known(row.agent.scopes)
		}
	};
}

/** Whether a task may be given to this assignee: the owner, a local agent or an MCP agent. */
export async function assigneeExists(db: Db, ownerId: string, id: string) {
	if (id === 'me') return true;
	const [mcp] = await db
		.select({ id: agent.id })
		.from(agent)
		.where(and(eq(agent.ownerId, ownerId), eq(agent.id, id)));
	if (mcp) return true;
	return (await listLocalAgents(db, ownerId)).some((a) => a.slug === id);
}

import { beforeAll, expect, it } from 'vitest';
import { hasScope } from './access.ts';
import {
	checkToken,
	createAgent,
	issueToken,
	listAgents,
	Refused,
	removeAgent,
	revokeToken,
	updateAgent
} from './agents.ts';
import { audit, pruneAudit, recentAudit } from './audit.ts';
import { auditEvent } from './db/schema.ts';
import { openDb, type Db } from './db/index.ts';
import { ensureUser } from './records.ts';

const NOW = new Date('2026-12-14T12:00:00Z');
let db: Db;
beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: 'o1', name: 'o1', email: 'o1@example.com' });
	await ensureUser(db, { id: 'o2', name: 'o2', email: 'o2@example.com' });
});

it('keeps only scopes it knows, so there is no way to hold "send"', async () => {
	const id = await createAgent(db, 'o1', { name: 'Reader', scopes: ['tasks:read', 'send', 'x'] });
	const [a] = (await listAgents(db, 'o1')).filter((x) => x.id === id);
	expect(a.scopes).toEqual(['tasks:read']);
	await updateAgent(db, 'o1', id, { scopes: ['messages:read', 'send'] });
	expect((await listAgents(db, 'o1')).find((x) => x.id === id)!.scopes).toEqual(['messages:read']);
});

it('refuses an odd name', async () => {
	await expect(createAgent(db, 'o1', { name: '<b>', scopes: [] })).rejects.toBeInstanceOf(Refused);
});

it('turns a good token into an agent principal, and stores only a hash', async () => {
	const id = await createAgent(db, 'o1', { name: 'Tasks', scopes: ['tasks:read'] });
	const token = (await issueToken(db, 'o1', id, 30, NOW))!;
	const listed = JSON.stringify(await listAgents(db, 'o1'));
	expect(listed).not.toContain(token);
	const check = await checkToken(db, token, NOW);
	expect(check.ok).toBe(true);
	if (check.ok) {
		expect(check.principal).toMatchObject({ kind: 'agent', id, ownerId: 'o1' });
		expect(hasScope(check.principal, 'tasks:read')).toBe(true);
		expect(hasScope(check.principal, 'people:read')).toBe(false);
	}
});

it('refuses an unknown, expired, revoked or switched-off token', async () => {
	const id = await createAgent(db, 'o1', { name: 'Brief', scopes: ['tasks:read'] });
	expect((await checkToken(db, 'cm_nothing', NOW)).ok).toBe(false);
	expect((await checkToken(db, 'not-ours', NOW)).ok).toBe(false);

	const short = (await issueToken(db, 'o1', id, 1, NOW))!;
	const later = new Date(NOW.getTime() + 2 * 86_400_000);
	expect(await checkToken(db, short, later)).toMatchObject({ ok: false, reason: 'expired' });

	const token = (await issueToken(db, 'o1', id, null, NOW))!;
	expect((await checkToken(db, token, later)).ok).toBe(true);
	await updateAgent(db, 'o1', id, { enabled: false });
	expect(await checkToken(db, token, NOW)).toMatchObject({ ok: false, reason: 'off' });
	await updateAgent(db, 'o1', id, { enabled: true });
	const tokenId = (await listAgents(db, 'o1'))
		.find((a) => a.id === id)!
		.tokens.find((t) => !t.expiresAt)!.id;
	expect(await revokeToken(db, 'o1', id, tokenId, NOW)).toBe(true);
	expect(await checkToken(db, token, NOW)).toMatchObject({ ok: false, reason: 'revoked' });
});

it("does not let one owner touch another owner's agent", async () => {
	const id = await createAgent(db, 'o1', { name: 'Mine', scopes: [] });
	expect(await issueToken(db, 'o2', id, null)).toBeNull();
	expect(await updateAgent(db, 'o2', id, { enabled: false })).toBe(false);
	expect(await removeAgent(db, 'o2', id)).toBe(false);
	expect(await removeAgent(db, 'o1', id)).toBe(true);
});

it('drops lines older than the keep time by itself when it logs', async () => {
	const old = new Date(Date.now() - 200 * 86_400_000);
	await db.insert(auditEvent).values({
		id: 'old-line',
		ownerId: 'o1',
		at: old,
		whoKind: 'user',
		whoId: 'o1',
		action: 'x',
		result: 'ok'
	});
	const who = { kind: 'user', id: 'o1', ownerId: 'o1', role: 'owner' } as const;
	await audit(db, { who, action: 'token.create', result: 'ok' });
	await new Promise((r) => setTimeout(r, 200));
	expect((await recentAudit(db, 'o1')).map((e) => e.id)).not.toContain('old-line');
});

it('logs events and drops the old ones', async () => {
	const who = { kind: 'user', id: 'o1', ownerId: 'o1', role: 'owner' } as const;
	await audit(db, { who, action: 'token.create', result: 'ok', detail: { days: 30 } });
	expect((await recentAudit(db, 'o1'))[0]).toMatchObject({ action: 'token.create', whoId: 'o1' });
	await pruneAudit(db, new Date(Date.now() + 200 * 86_400_000));
	expect(await recentAudit(db, 'o1')).toHaveLength(0);
});

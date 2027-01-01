import { and, desc, eq, lt } from 'drizzle-orm';
import type { Principal } from './access.ts';
import type { Db } from './db/index.ts';
import { auditEvent } from './db/schema.ts';

export type AuditEntry = {
	who: Principal;
	action: string;
	target?: string;
	result: 'ok' | 'denied' | 'failed';
	/** Counts, flags, and names of agents and settings. Never message text or a search term. */
	detail?: Record<string, number | boolean | string>;
};

/** How long the log is kept (user's default, 2026-12-14). It holds no message text. */
export const KEEP_DAYS = 180;

let lastPrune = 0;

/** Writes one line of the log. A log that cannot be written never stops what was asked. */
export async function audit(db: Db, entry: AuditEntry): Promise<void> {
	const { who, action, target, result, detail } = entry;
	try {
		await db.insert(auditEvent).values({
			id: crypto.randomUUID(),
			ownerId: who.ownerId,
			whoKind: who.kind,
			whoId: who.id,
			action,
			target: target ?? null,
			result,
			detail: detail ?? null
		});
	} catch (error) {
		console.error('Audit log:', error instanceof Error ? error.message : 'not written');
	}
	// Old lines go at most once a day per process, so the log is kept for KEEP_DAYS and no longer.
	if (Date.now() - lastPrune > 86_400_000) {
		lastPrune = Date.now();
		pruneAudit(db).catch(() => (lastPrune = 0));
	}
}

export async function recentAudit(db: Db, ownerId: string, limit = 50) {
	return db
		.select()
		.from(auditEvent)
		.where(eq(auditEvent.ownerId, ownerId))
		.orderBy(desc(auditEvent.at))
		.limit(Math.min(limit, 200));
}

export async function pruneAudit(db: Db, now = new Date()) {
	const cutoff = new Date(now.getTime() - KEEP_DAYS * 86_400_000);
	await db.delete(auditEvent).where(and(lt(auditEvent.at, cutoff)));
}

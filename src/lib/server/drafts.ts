/**
 * Persisted suggested reply drafts written by automations or local agents.
 * Drafts wait in the conversation for explicit human review ("Edit in box" or "Dismiss") —
 * nothing here can ever send a message.
 */
import { createHash } from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import type { Draft, Origin } from '../types.ts';
import type { Db } from './db/index.ts';
import { draft } from './db/schema.ts';
import { announce } from './feed.ts';
import { writtenSince } from './messages.ts';

function toDraft(row: typeof draft.$inferSelect): Draft {
	return {
		id: row.id,
		conversationId: row.conversationId,
		...(row.personId && { personId: row.personId }),
		text: row.text,
		why: row.why,
		by: row.by,
		...(row.ruleId && { ruleId: row.ruleId }),
		// A date in JSON is text.
		...(row.origin && { origin: { ...row.origin, at: new Date(row.origin.at) } }),
		createdAt: row.createdAt,
		...(row.basedOnMessageAt && { basedOnMessageAt: row.basedOnMessageAt })
	};
}

export async function listPendingDrafts(db: Db, ownerId: string): Promise<Draft[]> {
	const rows = await db
		.select()
		.from(draft)
		.where(and(eq(draft.ownerId, ownerId), eq(draft.status, 'pending')))
		.orderBy(desc(draft.createdAt));
	return rows.map(toDraft);
}

const dedupeId = (ownerId: string, key: string) =>
	`draft-${createHash('sha256').update(`${ownerId}\n${key}`).digest('hex').slice(0, 24)}`;

export async function saveDraft(
	db: Db,
	ownerId: string,
	input: {
		conversationId: string;
		personId?: string;
		text: string;
		why?: string;
		by: string;
		ruleId?: string;
		origin?: Origin;
		dedupeKey?: string;
		basedOnMessageAt?: Date;
	}
): Promise<{ id: string; added: boolean; why?: string }> {
	const text = input.text.trim().slice(0, 5000);
	if (!text) throw new Error('Draft text is empty.');

	if (input.dedupeKey) {
		const id = dedupeId(ownerId, input.dedupeKey);
		const [existing] = await db
			.select({ id: draft.id })
			.from(draft)
			.where(and(eq(draft.ownerId, ownerId), eq(draft.id, id)));
		if (existing) return { id, added: false };
	}
	// Manual and agent drafts have no rule, and are left alone.
	if (input.ruleId) {
		const why = await replaceRuleDraft(
			db,
			ownerId,
			input.ruleId,
			input.conversationId,
			input.basedOnMessageAt
		);
		if (why) return { id: '', added: false, why };
	}
	if (input.dedupeKey) {
		const id = dedupeId(ownerId, input.dedupeKey);
		await db.insert(draft).values({
			ownerId,
			id,
			conversationId: input.conversationId,
			personId: input.personId ?? null,
			text,
			why: (input.why ?? '').trim().slice(0, 1000),
			by: input.by.slice(0, 120),
			ruleId: input.ruleId ?? null,
			origin: input.origin ?? null,
			dedupeKey: input.dedupeKey,
			basedOnMessageAt: input.basedOnMessageAt ?? null,
			status: 'pending'
		});
		announce();
		return { id, added: true };
	}

	const id = `draft-${crypto.randomUUID()}`;
	await db.insert(draft).values({
		ownerId,
		id,
		conversationId: input.conversationId,
		personId: input.personId ?? null,
		text,
		why: (input.why ?? '').trim().slice(0, 1000),
		by: input.by.slice(0, 120),
		ruleId: input.ruleId ?? null,
		origin: input.origin ?? null,
		dedupeKey: null,
		basedOnMessageAt: input.basedOnMessageAt ?? null,
		status: 'pending'
	});
	announce();
	return { id, added: true };
}

export async function setDraftStatus(
	db: Db,
	ownerId: string,
	id: string,
	status: 'pending' | 'dismissed' | 'used' | 'expired'
): Promise<boolean> {
	const rows = await db
		.update(draft)
		.set({ status, updatedAt: new Date() })
		.where(and(eq(draft.ownerId, ownerId), eq(draft.id, id)))
		.returning({ id: draft.id });
	if (rows.length) announce();
	return rows.length > 0;
}

/**
 * A rule holds one pending draft a chat. Returns why this one should not be saved, or takes the
 * rule's earlier one away. Which is newer goes by the message each answers, not by which run
 * finished last.
 */
async function replaceRuleDraft(
	db: Db,
	ownerId: string,
	ruleId: string,
	conversationId: string,
	basedOn?: Date
): Promise<string | undefined> {
	if (basedOn && (await writtenSince(db, ownerId, conversationId, basedOn))) {
		return 'They have written since';
	}
	const theirs = and(
		eq(draft.ownerId, ownerId),
		eq(draft.ruleId, ruleId),
		eq(draft.conversationId, conversationId),
		eq(draft.status, 'pending')
	);
	const waiting = await db.select({ at: draft.basedOnMessageAt }).from(draft).where(theirs);
	if (basedOn && waiting.some((d) => d.at && d.at > basedOn)) return 'A newer draft is waiting';
	if (waiting.length) {
		await db.update(draft).set({ status: 'expired', updatedAt: new Date() }).where(theirs);
	}
	return undefined;
}

/**
 * Expires pending drafts on a conversation when a newer message arrives or the user replies.
 * Never throws so ingest/sending is never blocked by draft cleanup.
 */
export async function expireDraftsForConversation(
	db: Db,
	ownerId: string,
	conversationId: string,
	newerThan?: Date
): Promise<number> {
	try {
		const conds = [
			eq(draft.ownerId, ownerId),
			eq(draft.conversationId, conversationId),
			eq(draft.status, 'pending')
		];
		if (newerThan) conds.push(lt(draft.createdAt, newerThan));
		const rows = await db
			.update(draft)
			.set({ status: 'expired', updatedAt: new Date() })
			.where(and(...conds))
			.returning({ id: draft.id });
		if (rows.length) announce();
		return rows.length;
	} catch {
		return 0;
	}
}

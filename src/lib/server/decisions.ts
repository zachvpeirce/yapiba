/**
 * The record of what you said needs a reply (`reply_decision`), to check the rules against.
 * Marks on a chat are written by `messages.ts`, which knows what was showing at the time.
 */
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { RULES } from './classify/reply.ts';
import type { Db } from './db/index.ts';
import { replyDecision } from './db/schema.ts';

type Action = (typeof replyDecision.$inferSelect)['action'];

/** You took back your latest such decision, so it should not count. */
export async function undoDecision(db: Db, ownerId: string, match: SQL, actions: Action[]) {
	await db
		.update(replyDecision)
		.set({ undoneAt: sql`now()` })
		.where(
			and(
				eq(replyDecision.ownerId, ownerId),
				eq(
					replyDecision.id,
					sql`(select max(${replyDecision.id}) from ${replyDecision} where ${and(
						eq(replyDecision.ownerId, ownerId),
						match,
						inArray(replyDecision.action, actions),
						isNull(replyDecision.undoneAt)
					)})`
				)
			)
		);
}

/** "Never needs a reply" on a contact, set or cleared. */
export async function contactNever(db: Db, ownerId: string, contactId: string, on: boolean) {
	if (on) {
		await db
			.insert(replyDecision)
			.values({ ownerId, action: 'never', contactId, saved: true, rules: RULES });
	} else {
		await undoDecision(db, ownerId, eq(replyDecision.contactId, contactId), ['never']);
	}
}

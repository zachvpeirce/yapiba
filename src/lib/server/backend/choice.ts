/** Which source of messages the owner chose. Only one is read and sent with at a time. */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { ingestState, messageSource } from '../db/schema.ts';
import type { BackendId } from './index.ts';

export async function chosenSource(db: Db, ownerId: string): Promise<BackendId | undefined> {
	const [row] = await db
		.select({ source: messageSource.source })
		.from(messageSource)
		.where(eq(messageSource.ownerId, ownerId));
	return row?.source;
}

export async function chooseSource(db: Db, ownerId: string, source: BackendId) {
	await db
		.insert(messageSource)
		.values({ ownerId, source })
		.onConflictDoUpdate({
			target: messageSource.ownerId,
			set: { source, updatedAt: sql`now()` }
		});
	// A warning about the other one must not stay on the screen.
	await db
		.update(ingestState)
		.set({ lastError: null, updatedAt: sql`now()` })
		.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.conversationId, '')));
}

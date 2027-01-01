/** Wakes tasks snoozed "until they reply", once something new arrives. */
import { and, eq, sql } from 'drizzle-orm';
import { isSnoozed } from '../rules.ts';
import type { Db } from './db/index.ts';
import { conversation, task } from './db/schema.ts';
import { announce } from './feed.ts';
import { contactsOf } from './outbox.ts';
import { taskSchema } from './records.ts';

/**
 * `at` is when they last wrote in this chat. A task about the chat wakes; so does one about the
 * person alone, when this is a one-to-one chat with them. A group never wakes a person's task.
 */
export async function wakeForReply(
	db: Db,
	ownerId: string,
	conversationId: string,
	at: Date,
	now = new Date()
) {
	const rows = await db.select().from(task).where(eq(task.ownerId, ownerId));
	const waiting = rows
		.map((row) => ({ row, record: taskSchema.parse(row.data) }))
		.filter(
			({ record }) =>
				record.wakeOnReply &&
				isSnoozed(record, now) &&
				// Only what was said after it was put off counts.
				(record.statusChangedAt?.getTime() ?? 0) < at.getTime()
		);
	if (!waiting.length) return;

	const [chat] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, conversationId)));
	if (!chat) return;
	const contacts = new Set((await contactsOf(db, ownerId, chat)).map((p) => p.id));

	let woke = false;
	for (const { row, record } of waiting) {
		const about =
			record.conversationId === conversationId ||
			((!record.conversationId || !!record.origin?.aboutPerson) &&
				!!record.personId &&
				contacts.has(record.personId));
		if (!about) continue;
		const changed = await db
			.update(task)
			.set({
				data: { ...record, snoozedUntil: now, wakeOnReply: undefined, statusChangedAt: now },
				version: row.version + 1,
				updatedAt: sql`now()`
			})
			.where(and(eq(task.ownerId, ownerId), eq(task.id, row.id), eq(task.version, row.version)))
			.returning({ id: task.id });
		woke ||= changed.length > 0;
	}
	if (woke) announce();
}

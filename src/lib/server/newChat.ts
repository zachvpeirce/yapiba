/** Reads a chat just made into the history, so it can be shown and written in. */
import { and, eq, inArray } from 'drizzle-orm';
import type { MessageReader } from './backend/index.ts';
import { conversationId, ingestChats } from './beeper/ingest.ts';
import type { Db } from './db/index.ts';
import { channelIdentity, conversation, participant } from './db/schema.ts';

/**
 * Undefined when the chat could not be read yet. In a one-to-one chat the sender is linked to
 * the contact you picked, where nothing has linked or refused them already.
 */
export async function bringIn(
	db: Db,
	ownerId: string,
	reader: MessageReader,
	chatId: string,
	accountId: string,
	personId?: string,
	wait = 1000
): Promise<string | undefined> {
	const id = conversationId(accountId, chatId);
	const here = and(eq(conversation.ownerId, ownerId), eq(conversation.id, id));
	for (let tries = 0; tries < 3; tries++) {
		if (tries) await new Promise((done) => setTimeout(done, wait));
		try {
			const channels = new Map((await reader.accounts()).map((a) => [a.accountId, a.channel]));
			await ingestChats(db, ownerId, reader, [chatId], { channels, books: new Map() });
		} catch {
			continue;
		}
		if (!(await db.select({ id: conversation.id }).from(conversation).where(here)).length) continue;
		if (personId) await link(db, ownerId, id, personId);
		return id;
	}
}

async function link(db: Db, ownerId: string, id: string, personId: string) {
	const them = await db
		.select({ identity: channelIdentity })
		.from(participant)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId)
			)
		)
		.where(and(eq(participant.ownerId, ownerId), eq(participant.conversationId, id)));
	const free = them
		.map((r) => r.identity)
		.filter((i) => !i.confirmed && !i.rejected.includes(personId));
	if (them.length !== 1 || !free.length) return;
	await db
		.update(channelIdentity)
		.set({ contactId: personId, confirmed: true, onContact: false, candidates: [] })
		.where(
			and(
				eq(channelIdentity.ownerId, ownerId),
				inArray(
					channelIdentity.id,
					free.map((i) => i.id)
				)
			)
		);
}

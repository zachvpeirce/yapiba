/**
 * What the Settings screen shows about the two sources of messages, and what switching from the
 * one in use would leave behind.
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { activeBackend } from './backend/active.ts';
import { beeper } from './backend/beeper.ts';
import type { BackendId, MessageBackend } from './backend/index.ts';
import type { Db } from './db/index.ts';
import { conversation, outbox } from './db/schema.ts';
import { matrix } from './matrix/index.ts';
import { matrixConnection, mayToggle } from './matrix/connection.ts';
import { canSend } from './outbox.ts';

export type SourceStatus = {
	sample: boolean;
	source: BackendId;
	canSend: boolean;
	beeper: { connected: boolean };
	matrix: {
		connected: boolean;
		via: 'db' | 'env' | 'none';
		address?: string;
		sendOn: boolean;
		/** False where the environment names the server without `YAP_ALLOW_SEND=1`. */
		canToggle: boolean;
		/** Where the bridges are named. `none`: they cannot be signed in from Yapiba. */
		bridges: 'db' | 'env' | 'none';
		problem?: string;
	};
	/** For the source not in use: what choosing it would leave. */
	leaving: { chats: number; scheduled: number };
};

/** Stored chats that `target` cannot read or send in, and messages still waiting in them. */
export async function leftBehind(db: Db, ownerId: string, target: MessageBackend) {
	const chats = await db
		.select({ id: conversation.id, accountId: conversation.accountId })
		.from(conversation)
		.where(and(eq(conversation.ownerId, ownerId), ne(conversation.accountId, 'practice')));
	const left = chats.filter((chat) => !target.owns(chat.accountId)).map((chat) => chat.id);
	if (!left.length) return { chats: 0, scheduled: 0 };
	const waiting = await db
		.select({ id: outbox.id })
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				eq(outbox.state, 'scheduled'),
				inArray(outbox.conversationId, left)
			)
		);
	return { chats: left.length, scheduled: waiting.length };
}

export async function sourceStatus(db: Db, ownerId: string): Promise<SourceStatus> {
	const sample = !!process.env.YAP_SAMPLE;
	const source = (await activeBackend(db, ownerId)).id;
	let problem: string | undefined;
	const found = await matrixConnection(db, ownerId).catch((error: Error) => {
		problem = error.message;
		return undefined;
	});
	// Only a stored connection can fail, and it must still be one you can remove.
	const via = found?.via ?? (problem ? 'db' : 'none');
	return {
		sample,
		source,
		canSend: await canSend(db, ownerId),
		beeper: { connected: await beeper.connected(db, ownerId) },
		matrix: {
			connected: await matrix.connected(db, ownerId),
			via,
			address: found?.config.url,
			sendOn: !!found?.sendOn,
			canToggle: !!found && mayToggle(found.via),
			bridges: found?.bridgesVia ?? 'none',
			problem
		},
		leaving: await leftBehind(db, ownerId, source === 'beeper' ? matrix : beeper)
	};
}

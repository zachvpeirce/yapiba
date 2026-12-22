import { expect, it } from 'vitest';
import { openDb } from './db/index.ts';
import { conversation } from './db/schema.ts';
import { chat } from './messages.ts';
import { ensureUser } from './records.ts';

it('marks chats from a source that is not connected', async () => {
	const db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'me', email: 'me@example.com' });
	const found = async (accountId: string) => {
		const row = { ownerId: 'me', id: accountId, accountId, chatId: accountId };
		await db.insert(conversation).values({ ...row, channel: 'WhatsApp', kind: 'direct' });
		return (await chat(db, 'me', { conversation: accountId })).conversations[0];
	};
	// Beeper is the source here: no Matrix server is set.
	expect((await found('matrix:whatsapp')).away).toBe(true);
	expect((await found('wa')).away).toBeUndefined();
	expect((await found('practice')).away).toBeUndefined();
});

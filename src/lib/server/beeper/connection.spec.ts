import { and, eq } from 'drizzle-orm';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterAll, expect, it, vi } from 'vitest';
import { openDb } from '../db/index.ts';
import { ingestState } from '../db/schema.ts';
import { ensureUser } from '../records.ts';
import { runOnce } from './connection.ts';
import { gvAccount, gvChat, history, settle, standin } from './standin.ts';

afterAll(() => vi.unstubAllEnvs());

it('takes an old warning away as soon as Beeper answers, before the run ends', async () => {
	const db = await openDb({});
	await ensureUser(db, { id: 'local-owner', name: 'Local', email: 'owner@localhost' });
	const warning = async () =>
		(
			await db
				.select()
				.from(ingestState)
				.where(and(eq(ingestState.ownerId, 'local-owner'), eq(ingestState.conversationId, '')))
		)[0]?.lastError;

	vi.stubEnv('OIDC_ISSUER', '');
	vi.stubEnv('BEEPER_TOKEN', 'made-up-token');
	// Nothing listens here.
	vi.stubEnv('BEEPER_PORT', '1');
	vi.spyOn(console, 'log').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});
	await runOnce(db, true);
	expect(await warning()).toContain('did not answer');

	const chat = gvChat('15555550101', 'Pretend Person');
	const data = settle({
		accounts: [gvAccount],
		chats: [chat],
		messages: { [chat.id]: history(chat, 2, new Date()) }
	});
	const server = standin(data).serve(0, 'made-up-token');
	await once(server, 'listening');
	vi.stubEnv('BEEPER_PORT', String((server.address() as AddressInfo).port));
	const during: Promise<unknown>[] = [];
	server.on('request', (request) => {
		if (request.url?.includes('/messages')) during.push(warning());
	});
	await runOnce(db, true);
	expect(await Promise.all(during)).toEqual([null]);
	expect(await warning()).toBeNull();
	server.close();
});

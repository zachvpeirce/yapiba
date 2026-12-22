import { expect, it, vi } from 'vitest';
import { saveBeeperToken } from '../beeper/token.ts';
import { openDb } from '../db/index.ts';
import { ensureUser } from '../records.ts';
import { step } from './messages.ts';

it('is done once a source of messages is connected', async () => {
	vi.stubEnv('YAP_ENCRYPTION_KEY', 'fake-encryption-key-alpha-0123456789');
	const db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'me', email: 'me@example.com' });
	expect(await step(db, 'me')).toMatchObject({ id: 'messages', done: false });
	await saveBeeperToken(db, 'me', 'made-up');
	expect(await step(db, 'me')).toMatchObject({ done: true, href: '/settings/channels' });
	vi.unstubAllEnvs();
});

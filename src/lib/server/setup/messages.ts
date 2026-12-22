/** The messages step of setup: done once a source of messages is connected. */
import { activeBackend } from '../backend/active.ts';
import type { Db } from '../db/index.ts';
import type { SetupStep } from './index.ts';

export async function step(db: Db, ownerId: string): Promise<SetupStep> {
	const backend = await activeBackend(db, ownerId);
	return {
		id: 'messages',
		title: 'Messages',
		done: await backend.connected(db, ownerId),
		href: '/settings/channels',
		optional: false
	};
}

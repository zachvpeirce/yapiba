/** One sync run with Google: pull, then the shared merge (`contacts-sync.ts`). */
import { eq } from 'drizzle-orm';
import { syncContacts, type Report } from '../../contacts-sync.ts';
import { contactsHost, inTurn, linkStore } from '../contacts-host.ts';
import type { Db } from '../db/index.ts';
import { googleConnection } from '../db/schema.ts';
import type { GoogleApi } from './api.ts';
import { googleProvider } from './provider.ts';

export { TooManyRemoved, type Report } from '../../contacts-sync.ts';

/**
 * With `preview`, reads Google and counts what would happen, changing no person and nothing
 * in Google. Otherwise does nothing until syncing has been switched on.
 */
export function runSync(
	db: Db,
	ownerId: string,
	api: GoogleApi,
	{ preview = false } = {}
): Promise<Report | undefined> {
	return inTurn(ownerId, async () => {
		const [connection] = await db
			.select()
			.from(googleConnection)
			.where(eq(googleConnection.ownerId, ownerId));
		if (!connection || (!preview && !connection.enabled)) return;
		const mine = eq(googleConnection.ownerId, ownerId);
		let report: Report;
		try {
			const provider = googleProvider(api);
			const contacts = await provider.pull(db, ownerId);
			const host = await contactsHost(db, ownerId, await linkStore(db, ownerId, 'google'));
			report = await syncContacts(host, provider, contacts, {
				db,
				ownerId,
				decisions: connection.decisions,
				preview,
				firstLink: 'theirs',
				newPersonId: (resourceName) => `google-${resourceName.split('/').at(-1)}`
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Something went wrong.';
			await db
				.update(googleConnection)
				.set({ lastError: message, lastRunAt: new Date() })
				.where(mine);
			throw error;
		}
		await db
			.update(googleConnection)
			.set({ report, lastError: null, lastRunAt: new Date() })
			.where(mine);
		return report;
	});
}

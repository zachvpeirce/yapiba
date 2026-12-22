/** One sync run with a CardDAV server: pull, then the shared merge (`contacts-sync.ts`). */
import { eq } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { syncContacts, type Report } from '../../contacts-sync.ts';
import { contactsHost, inTurn, linkStore } from '../contacts-host.ts';
import type { Db } from '../db/index.ts';
import { carddavConnection } from '../db/schema.ts';
import type { CardDavClient } from './client.ts';
import { carddavProvider } from './provider.ts';

/**
 * With `preview`, reads the address book and counts what would happen, changing no person and
 * nothing on the server. Otherwise does nothing until syncing has been switched on.
 */
export function runSync(
	db: Db,
	ownerId: string,
	client: CardDavClient,
	{ preview = false } = {}
): Promise<Report | undefined> {
	return inTurn(ownerId, async () => {
		const mine = eq(carddavConnection.ownerId, ownerId);
		const [connection] = await db.select().from(carddavConnection).where(mine);
		if (!connection || (!preview && !connection.enabled)) return;
		let report: Report;
		try {
			const provider = carddavProvider(client, connection.bookUrl);
			const contacts = await provider.pull(db, ownerId);
			const host = await contactsHost(db, ownerId, await linkStore(db, ownerId, 'carddav'));
			report = await syncContacts(host, provider, contacts, {
				db,
				ownerId,
				decisions: connection.decisions,
				preview,
				firstLink: 'combine',
				newPersonId: (href) =>
					`carddav-${createHash('sha256').update(href).digest('hex').slice(0, 24)}`
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Something went wrong.';
			await db
				.update(carddavConnection)
				.set({ lastError: message, lastRunAt: new Date() })
				.where(mine);
			throw error;
		}
		await db
			.update(carddavConnection)
			.set({ report, lastError: null, lastRunAt: new Date() })
			.where(mine);
		return report;
	});
}

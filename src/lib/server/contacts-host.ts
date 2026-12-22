/** The people of one owner, as a contact sync reads and saves them. */
import { and, eq, sql } from 'drizzle-orm';
import type { Agreed, ProviderId, SyncHost, SyncLink } from '../contacts-sync.ts';
import type { Db } from './db/index.ts';
import { contactSyncLink } from './db/schema.ts';
import { load, save } from './records.ts';
import { loadTiers } from './tiers.ts';

export type LinkStore = {
	links: SyncLink[];
	link: SyncHost['link'];
};

const ofProvider = (ownerId: string, provider: ProviderId) =>
	and(eq(contactSyncLink.ownerId, ownerId), eq(contactSyncLink.provider, provider));

export const linkAt = (ownerId: string, provider: ProviderId, externalId: string) =>
	and(ofProvider(ownerId, provider), eq(contactSyncLink.externalId, externalId));

export async function linksOf(db: Db, ownerId: string, provider: ProviderId): Promise<SyncLink[]> {
	const rows = await db.select().from(contactSyncLink).where(ofProvider(ownerId, provider));
	return rows.map((r) => ({
		externalId: r.externalId,
		personId: r.personId,
		base: r.base as Agreed | null
	}));
}

export async function setLink(db: Db, ownerId: string, provider: ProviderId, link: SyncLink) {
	const values = { personId: link.personId, base: link.base };
	await db
		.insert(contactSyncLink)
		.values({ ownerId, provider, externalId: link.externalId, ...values })
		.onConflictDoUpdate({
			target: [contactSyncLink.ownerId, contactSyncLink.provider, contactSyncLink.externalId],
			set: { ...values, updatedAt: sql`now()` }
		});
}

/** A contact the address book now calls something else stays the same person's. */
export async function moveLink(
	db: Db,
	ownerId: string,
	provider: ProviderId,
	from: string,
	to: string
) {
	await db
		.update(contactSyncLink)
		.set({ externalId: to })
		.where(linkAt(ownerId, provider, from));
}

export const linkStore = async (
	db: Db,
	ownerId: string,
	provider: ProviderId
): Promise<LinkStore> => ({
	links: await linksOf(db, ownerId, provider),
	link: (link) => setLink(db, ownerId, provider, link)
});

export async function contactsHost(db: Db, ownerId: string, store: LinkStore): Promise<SyncHost> {
	const stored = await load(db, ownerId);
	const versions = stored.versions;
	const { imported } = await loadTiers(db, ownerId);
	return {
		people: stored.people,
		links: store.links,
		link: store.link,
		importedTier: imported,
		async keep(person) {
			const key = `person:${person.id}`;
			const [result] = await save(db, ownerId, [
				{ kind: 'person', version: versions[key] ?? 0, record: person }
			]);
			if (!result.ok) return result.why === 'invalid' ? 'invalid' : 'changed';
			versions[key] = result.version;
			return 'saved';
		}
	};
}

const running = new Map<string, Promise<unknown>>();

/** Runs for one owner never overlap, whichever address book they are for. */
export function inTurn<T>(ownerId: string, work: () => Promise<T>): Promise<T> {
	const next = (running.get(ownerId) ?? Promise.resolve()).then(work, work);
	running.set(
		ownerId,
		next.catch(() => {})
	);
	return next;
}

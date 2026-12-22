/** The Contacts step of first-run setup. */
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { carddavConnection, googleConnection, person } from '../db/schema.ts';
import type { SetupStep } from './index.ts';

/** Done once anyone is in People, or an address book is syncing, even an empty one. */
export async function step(db: Db, ownerId: string): Promise<SetupStep> {
	const people = await db
		.select({ id: person.id })
		.from(person)
		.where(eq(person.ownerId, ownerId))
		.limit(1);
	const syncing = await db
		.select({ ownerId: googleConnection.ownerId })
		.from(googleConnection)
		.where(and(eq(googleConnection.ownerId, ownerId), eq(googleConnection.enabled, true)));
	const books = await db
		.select({ ownerId: carddavConnection.ownerId })
		.from(carddavConnection)
		.where(and(eq(carddavConnection.ownerId, ownerId), eq(carddavConnection.enabled, true)));
	return {
		id: 'contacts',
		title: 'Contacts',
		done: people.length + syncing.length + books.length > 0,
		href: '/settings/contacts',
		// Yapiba works with no address book: people can be added by hand.
		optional: true
	};
}

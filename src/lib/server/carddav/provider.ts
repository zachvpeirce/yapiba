/**
 * A CardDAV address book as a contact provider. Each card is kept as the server last held it, so
 * a pull reads only what changed and a write keeps every property Yapiba does not read.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
	checkRemovals,
	emptySynced,
	type ContactChange,
	type ContactProvider,
	type ExternalContact,
	type Pushed
} from '../../contacts-sync.ts';
import { linksOf, moveLink } from '../contacts-host.ts';
import type { Db } from '../db/index.ts';
import { carddavContact } from '../db/schema.ts';
import {
	cardMainPhone,
	cardPersonId,
	cardUid,
	filledFields,
	parseCards,
	readCard,
	writeCard,
	writeCardText,
	type Card
} from '../vcard.ts';
import { CardDavError, type CardDavClient, type Stored } from './client.ts';

type Row = typeof carddavContact.$inferSelect;

const rowsOf = (db: Db, ownerId: string) =>
	db.select().from(carddavContact).where(eq(carddavContact.ownerId, ownerId));

const at = (ownerId: string, href: string) =>
	and(eq(carddavContact.ownerId, ownerId), eq(carddavContact.href, href));

async function keep(db: Db, ownerId: string, { href, etag, card }: Stored) {
	const values = { etag, card, deleted: false };
	await db
		.insert(carddavContact)
		.values({ ownerId, href, ...values })
		.onConflictDoUpdate({
			target: [carddavContact.ownerId, carddavContact.href],
			set: { ...values, updatedAt: sql`now()` }
		});
}

const cardOf = (text: string): Card => parseCards(text)[0] ?? [];

/** A list of people (Apple writes its groups as cards) is not a contact. */
const isGroup = (card: Card) =>
	card.some(
		(p) =>
			(p.name === 'KIND' || p.name === 'X-ADDRESSBOOKSERVER-KIND') &&
			p.value.toLowerCase() === 'group'
	);

function toExternal(row: Pick<Row, 'href' | 'card' | 'deleted'>): ExternalContact | undefined {
	const card = cardOf(row.card);
	const fields = { ...emptySynced(), ...readCard(card) };
	if (isGroup(card) || !filledFields(fields).length) return;
	return {
		id: row.href,
		fields,
		mainPhone: cardMainPhone(card),
		personId: cardPersonId(card),
		...(row.deleted && { deleted: true }),
		raw: row
	};
}

async function read(db: Db, ownerId: string, client: CardDavClient, book: string) {
	const listed = await client.list(book);
	const rows = new Map((await rowsOf(db, ownerId)).map((r) => [r.href, r]));
	const changed = listed.filter((l) => {
		const row = rows.get(l.href);
		return !row || row.deleted || row.etag !== l.etag;
	});
	const fresh = await client.read(
		book,
		changed.map((c) => c.href)
	);

	const present = new Set(listed.map((l) => l.href));
	const gone = [...rows.values()].filter((r) => !r.deleted && !present.has(r.href));
	const links = new Set((await linksOf(db, ownerId, 'carddav')).map((l) => l.externalId));

	// A card filed under a new name keeps its person: it is known by its UID.
	const uids = new Map(
		fresh.filter((f) => !rows.has(f.href)).map((f) => [cardUid(cardOf(f.card)), f.href])
	);
	const moved = new Map<string, string>();
	for (const row of gone) {
		const uid = cardUid(cardOf(row.card));
		const to = uid ? uids.get(uid) : undefined;
		if (to && links.has(row.href)) moved.set(row.href, to);
	}

	const linked = [...links].filter((href) => rows.get(href)?.deleted === false);
	const removing = gone.filter((r) => links.has(r.href) && !moved.has(r.href)).length;
	checkRemovals(removing, linked.length, 'the address book');

	for (const card of fresh) await keep(db, ownerId, card);
	for (const row of gone) {
		const to = moved.get(row.href);
		if (to) await moveLink(db, ownerId, 'carddav', row.href, to);
		if (links.has(row.href) && !to) {
			await db.update(carddavContact).set({ deleted: true }).where(at(ownerId, row.href));
		} else await db.delete(carddavContact).where(at(ownerId, row.href));
	}
}

export function carddavProvider(client: CardDavClient, book: string): ContactProvider {
	async function write(db: Db, ownerId: string, change: ContactChange): Promise<Pushed> {
		let href: string;
		let card: Card;
		let etag: string | undefined;
		if (change.kind === 'create') {
			href = new URL(`${crypto.randomUUID()}.vcf`, book.endsWith('/') ? book : `${book}/`).href;
			card = writeCard([], change.fields, filledFields(change.fields), {
				personId: change.personId
			});
		} else {
			const row = change.contact.raw as Row;
			href = change.contact.id;
			etag = row.etag;
			card = writeCard(cardOf(row.card), change.fields, change.changed, {
				personId: change.personId,
				mainPhone: change.mainPhone
			});
		}
		const saved = await client.put(href, writeCardText(card), etag);
		if (saved === 'stale') return { ok: false, why: 'stale' };
		await keep(db, ownerId, saved);
		return { ok: true, saved: toExternal({ ...saved, deleted: false })! };
	}

	return {
		id: 'carddav',
		async pull(db, ownerId) {
			await read(db, ownerId, client, book);
			return (await rowsOf(db, ownerId)).flatMap((r) => toExternal(r) ?? []);
		},
		async push(db, ownerId, changes) {
			const results: Pushed[] = [];
			for (const change of changes) {
				try {
					results.push(await write(db, ownerId, change));
				} catch (error) {
					// One refused contact must not stop the rest. Anything else stops the run.
					if (
						!(error instanceof CardDavError) ||
						![400, 403, 404, 409, 413, 415].includes(error.status)
					) {
						throw error;
					}
					results.push({ ok: false, why: 'refused' });
				}
			}
			return results;
		}
	};
}

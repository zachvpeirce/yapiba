/**
 * Google Contacts as a contact provider. What Google sent is kept in `google_contact`, so a
 * pull asks only for what changed and a write keeps the parts Yapiba does not read.
 */
import { and, eq, sql } from 'drizzle-orm';
import {
	checkRemovals,
	differing,
	emptySynced,
	type ContactChange,
	type ContactProvider,
	type Pushed
} from '../../contacts-sync.ts';
import { GOOGLE_FIELD, toExternal, toGoogle } from '../../google-sync.ts';
import type { GooglePerson } from '../../google.ts';
import { linksOf, moveLink } from '../contacts-host.ts';
import type { Db } from '../db/index.ts';
import { googleConnection, googleContact } from '../db/schema.ts';
import { GoogleError, isExpiredToken, isStale, type GoogleApi } from './api.ts';

type Row = typeof googleContact.$inferSelect;

const rowsOf = (db: Db, ownerId: string) =>
	db.select().from(googleContact).where(eq(googleContact.ownerId, ownerId));

const at = (ownerId: string, resourceName: string) =>
	and(eq(googleContact.ownerId, ownerId), eq(googleContact.resourceName, resourceName));

async function setRow(db: Db, ownerId: string, resourceName: string, values: Partial<Row>) {
	await db
		.insert(googleContact)
		.values({ record: {}, ...values, ownerId, resourceName })
		.onConflictDoUpdate({
			target: [googleContact.ownerId, googleContact.resourceName],
			set: { ...values, updatedAt: sql`now()` }
		});
}

async function read(db: Db, ownerId: string, api: GoogleApi, token: string | null) {
	const groups = await api.listGroups();
	let result;
	let full = !token;
	try {
		result = await api.listContacts(token ?? undefined);
	} catch (error) {
		if (!token || !isExpiredToken(error)) throw error;
		full = true;
		result = await api.listContacts();
	}

	const rows = new Map((await rowsOf(db, ownerId)).map((r) => [r.resourceName, r]));
	const here = result.people.filter((p) => p.resourceName && !p.metadata?.deleted);
	const gone = new Set(
		result.people.flatMap((p) => (p.metadata?.deleted && p.resourceName ? [p.resourceName] : []))
	);
	if (full) {
		const seen = new Set(here.map((p) => p.resourceName));
		for (const name of rows.keys()) if (!seen.has(name)) gone.add(name);
	}

	const links = new Map((await linksOf(db, ownerId, 'google')).map((l) => [l.externalId, l]));

	// A contact merged or renamed in Google keeps its person.
	const moved = new Map<string, string>();
	for (const p of here) {
		const old = p.metadata?.previousResourceNames?.find((name) => links.has(name));
		if (old && !links.has(p.resourceName!)) {
			moved.set(p.resourceName!, old);
			links.delete(old);
			gone.delete(old);
		}
	}

	const linked = [...links.keys()].filter((name) => rows.get(name)?.deleted === false);
	const removing = linked.filter((name) => gone.has(name)).length;
	checkRemovals(removing, linked.length, 'Google');

	for (const person of here) {
		const name = person.resourceName!;
		await setRow(db, ownerId, name, { record: person, deleted: false });
		const old = moved.get(name);
		if (old) {
			await moveLink(db, ownerId, 'google', old, name);
			await db.delete(googleContact).where(at(ownerId, old));
		}
	}
	for (const name of gone) {
		const row = rows.get(name);
		if (!row) continue;
		if (links.has(name)) await setRow(db, ownerId, name, { record: row.record, deleted: true });
		else await db.delete(googleContact).where(at(ownerId, name));
	}

	await db
		.update(googleConnection)
		.set({ groups, syncToken: result.syncToken ?? null })
		.where(eq(googleConnection.ownerId, ownerId));
	return groups;
}

export function googleProvider(api: GoogleApi): ContactProvider {
	/** The owner's labels: resource name to name. */
	let groups: Record<string, string> = {};

	async function addLabels(labels: string[]) {
		const known = new Set(Object.values(groups));
		for (const name of labels) {
			if (!known.has(name)) groups[await api.createGroup(name)] = name;
		}
	}

	async function write(db: Db, ownerId: string, change: ContactChange): Promise<Pushed> {
		const saved = async (record: GooglePerson): Promise<Pushed> => {
			await setRow(db, ownerId, record.resourceName!, { record });
			return { ok: true, saved: toExternal(record, groups) };
		};

		if (change.kind === 'create') {
			await addLabels(change.fields.labels);
			const filled = differing(emptySynced(), change.fields);
			return saved(
				await api.createContact(toGoogle({}, change.fields, filled, groups, change.personId))
			);
		}

		const { contact, fields, changed, mainPhone, personId } = change;
		const record = contact.raw as GooglePerson;
		if (changed.includes('labels')) await addLabels(fields.labels);
		const body = {
			resourceName: contact.id,
			etag: record.etag,
			metadata: record.metadata,
			...toGoogle(record, fields, changed, groups, personId, mainPhone)
		};
		const mask = [
			...new Set([
				...changed.map((f) => GOOGLE_FIELD[f]),
				...(mainPhone ? [GOOGLE_FIELD.phones] : []),
				'clientData'
			])
		];
		try {
			return await saved(await api.updateContact(contact.id, body, mask));
		} catch (error) {
			if (!isStale(error)) throw error;
			// Changed in Google since we read it: take the new copy and merge next run.
			await setRow(db, ownerId, contact.id, { record: await api.getContact(contact.id) });
			return { ok: false, why: 'stale' };
		}
	}

	return {
		id: 'google',
		async pull(db, ownerId) {
			const [connection] = await db
				.select({ syncToken: googleConnection.syncToken })
				.from(googleConnection)
				.where(eq(googleConnection.ownerId, ownerId));
			groups = await read(db, ownerId, api, connection?.syncToken ?? null);
			return (await rowsOf(db, ownerId)).map((r) =>
				toExternal(
					{ ...(r.record as GooglePerson), resourceName: r.resourceName },
					groups,
					r.deleted
				)
			);
		},
		async push(db, ownerId, changes) {
			const results: Pushed[] = [];
			for (const change of changes) {
				try {
					results.push(await write(db, ownerId, change));
				} catch (error) {
					// One refused contact must not stop the rest. Sign-in and rate limits stop the run.
					if (!(error instanceof GoogleError) || ![400, 404].includes(error.status)) throw error;
					results.push({ ok: false, why: 'refused' });
				}
			}
			return results;
		}
	};
}

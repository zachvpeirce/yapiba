/** Which contact each handle belongs to. See docs/MESSAGES.md. */
import { and, eq, sql } from 'drizzle-orm';
import { emptyContact, splitName } from '../../contact.ts';
import { contactIndex, e164, sameHandle } from '../../handles.ts';
import type { Linkable, Linked } from '../../inbox.ts';
import { previewText } from '../../plain.ts';
import { like } from '../messages.ts';
import type { Channel, Person } from '../../types.ts';
import type { Db } from '../db/index.ts';
import { channelIdentity, conversation, participant } from '../db/schema.ts';
import { load, save } from '../records.ts';
import { loadTiers } from '../tiers.ts';

type Identity = typeof channelIdentity.$inferSelect;

const where = (ownerId: string, id: string) =>
	and(eq(channelIdentity.ownerId, ownerId), eq(channelIdentity.id, id));

const set = (db: Db, ownerId: string, id: string, values: Partial<Identity>) =>
	db
		.update(channelIdentity)
		.set({ ...values, updatedAt: sql`now()` })
		.where(where(ownerId, id));

const isOn = (person: Person, row: Identity) =>
	person.identities.some((i) => i.channel === row.channel && sameHandle(i.handle, row.normalised));

/** A handle with neither a number nor a username has nothing to write on a contact. */
const writable = (row: Identity) => !row.normalised.startsWith('id:');

function withHandle(person: Person, row: Identity): Person {
	return {
		...person,
		identities: [
			...person.identities,
			{
				id: crypto.randomUUID(),
				channel: row.channel as Channel,
				handle: row.handle,
				preferred: !person.identities.length,
				confirmed: true
			}
		]
	};
}

async function savePerson(
	db: Db,
	ownerId: string,
	person: Person,
	versions: Record<string, number>
) {
	const key = `person:${person.id}`;
	const [result] = await save(db, ownerId, [
		{ kind: 'person', version: versions[key] ?? 0, record: person }
	]);
	if (result.ok) versions[key] = result.version;
	return result.ok;
}

/**
 * Links what can be linked safely and notes who the rest might be. A confirmed link is never
 * redone; one you removed from the contact is not made again. True when it wrote on a contact.
 */
export async function linkHandles(db: Db, ownerId: string) {
	const rows = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, ownerId));
	if (!rows.length) return false;
	const stored = await load(db, ownerId);
	const people = new Map(stored.people.map((p) => [p.id, p]));
	const match = contactIndex(stored.people);
	let wrote = false;

	async function onContact(row: Identity, person: Person) {
		if (!writable(row)) return;
		if (!isOn(person, row)) {
			const next = withHandle(person, row);
			// Changed elsewhere meanwhile: the next run tries again.
			if (!(await savePerson(db, ownerId, next, stored.versions))) return;
			people.set(next.id, next);
			wrote = true;
		}
		await set(db, ownerId, row.id, { onContact: true });
	}

	for (const row of rows) {
		const linked = row.confirmed && row.contactId ? people.get(row.contactId) : undefined;
		if (linked) {
			if (row.onContact && !isOn(linked, row)) {
				await set(db, ownerId, row.id, {
					contactId: null,
					confirmed: false,
					onContact: false,
					candidates: [],
					rejected: [...new Set([...row.rejected, linked.id])]
				});
			} else if (!row.onContact) await onContact(row, linked);
			continue;
		}
		const found = match(row.channel as Channel, row, row.rejected);
		const person = found.link ? people.get(found.link) : undefined;
		if (person) {
			await set(db, ownerId, row.id, { contactId: person.id, confirmed: true, candidates: [] });
			await onContact(row, person);
		} else if (row.contactId || String(row.candidates) !== String(found.candidates)) {
			await set(db, ownerId, row.id, {
				contactId: null,
				confirmed: false,
				onContact: false,
				candidates: found.candidates
			});
		}
	}
	return wrote;
}

/** Counts only, so the log can say how matching went without naming anyone. */
export async function linkCounts(db: Db, ownerId: string) {
	const rows = await db.select().from(channelIdentity).where(eq(channelIdentity.ownerId, ownerId));
	const { people } = await load(db, ownerId);
	return {
		handles: rows.length,
		numbers: rows.filter((r) => r.normalised.startsWith('+')).length,
		linked: rows.filter((r) => r.confirmed && r.contactId).length,
		contactsWithPhone: people.filter((p) => p.phones.some((n) => e164(n.e164 || n.value))).length
	};
}

/**
 * Your answer to "is this them?". A yes also puts the number on the contact, which is how
 * Google Contacts gets it.
 */
export async function answerLink(
	db: Db,
	ownerId: string,
	{ identityId, personId, yes }: { identityId: string; personId: string; yes: boolean }
): Promise<boolean> {
	const [row] = await db.select().from(channelIdentity).where(where(ownerId, identityId));
	if (!row || (row.confirmed && row.contactId)) return false;

	if (!yes) {
		await set(db, ownerId, row.id, {
			candidates: row.candidates.filter((id) => id !== personId),
			rejected: [...new Set([...row.rejected, personId])]
		});
		return true;
	}

	const stored = await load(db, ownerId);
	let person = stored.people.find((p) => p.id === personId);
	if (!person) return false;
	if (writable(row)) {
		if (!isOn(person, row)) person = withHandle(person, row);
		const number = e164(row.normalised);
		if (number && !person.phones.some((p) => e164(p.e164 || p.value) === number)) {
			person = { ...person, phones: [...person.phones, { value: number, type: row.channel }] };
		}
		if (!(await savePerson(db, ownerId, person, stored.versions))) return false;
	}
	await set(db, ownerId, row.id, {
		contactId: personId,
		confirmed: true,
		onContact: writable(row),
		candidates: [],
		rejected: row.rejected.filter((id) => id !== personId)
	});
	return true;
}

/**
 * A sender you do not have yet becomes a contact under the name you give, linked the same way
 * as a yes. Only ever asked for by you: nothing adds a contact by itself.
 */
export async function addContact(
	db: Db,
	ownerId: string,
	{ identityId, name }: { identityId: string; name: string }
): Promise<boolean> {
	const [row] = await db.select().from(channelIdentity).where(where(ownerId, identityId));
	if (!row || (row.confirmed && row.contactId) || !name.trim()) return false;
	const person: Person = {
		...emptyContact(),
		id: crypto.randomUUID(),
		name: splitName(name),
		tier: (await loadTiers(db, ownerId)).added,
		about: '',
		identities: [],
		notes: []
	};
	if (!(await savePerson(db, ownerId, person, {}))) return false;
	return answerLink(db, ownerId, { identityId, personId: person.id, yes: true });
}

/** The senders in messages linked to this contact, with or without a handle to write down. */
export async function linkedTo(db: Db, ownerId: string, personId: string): Promise<Linked[]> {
	const rows = await db
		.select()
		.from(channelIdentity)
		.where(
			and(
				eq(channelIdentity.ownerId, ownerId),
				eq(channelIdentity.contactId, personId),
				eq(channelIdentity.confirmed, true)
			)
		)
		.orderBy(channelIdentity.channel, channelIdentity.id);
	return rows.map((row) => ({
		identityId: row.id,
		channel: row.channel as Channel,
		name: row.name || row.handle,
		...(writable(row) && { handle: row.handle })
	}));
}

const LINKABLE = 30;

/**
 * One-to-one chats that could be linked to this contact, for you to choose from: everyone not
 * already theirs. Someone linked to another contact is listed with whose they are, and cannot
 * be taken from here. With nothing typed, those the network calls by their name come first.
 */
export async function findChats(
	db: Db,
	ownerId: string,
	{ personId, query }: { personId: string; query: string }
): Promise<Linkable[]> {
	const about = sql`concat_ws(' ', ${channelIdentity.name}, ${channelIdentity.handle}, ${channelIdentity.channel}, ${conversation.title})`;
	// A number is found however it is spaced.
	const digits = /^[+\d\s().-]+$/.test(query) ? query.replace(/\D/g, '') : '';
	const words = query.split(/\s+/).filter(Boolean);
	const matches = digits
		? sql`regexp_replace(${channelIdentity.handle}, '\\D', '', 'g') like ${like(digits)}`
		: and(...words.map((word) => sql`${about} ilike ${like(word)}`));

	// Only an empty search needs to know who they are, so typing does not read every record.
	const person = words.length
		? undefined
		: (await load(db, ownerId)).people.find((p) => p.id === personId);
	if (!words.length && !person) return [];
	const names = !person
		? []
		: [person.name.given, person.name.family, person.nickname].filter(
				(name): name is string => !!name && name.length > 2
			);
	const theirs = names.length
		? sql`(${sql.join(
				names.map((name) => sql`${channelIdentity.name} ilike ${like(name)}`),
				sql` or `
			)}) desc`
		: undefined;

	const rows = await db
		.select({
			identity: channelIdentity,
			lastAt: conversation.lastMessageAt,
			lastText: conversation.lastText
		})
		.from(participant)
		.innerJoin(
			channelIdentity,
			and(
				eq(channelIdentity.ownerId, participant.ownerId),
				eq(channelIdentity.id, participant.identityId)
			)
		)
		.innerJoin(
			conversation,
			and(
				eq(conversation.ownerId, participant.ownerId),
				eq(conversation.id, participant.conversationId)
			)
		)
		.where(
			and(
				eq(participant.ownerId, ownerId),
				eq(conversation.kind, 'direct'),
				sql`not (${channelIdentity.confirmed} and coalesce(${channelIdentity.contactId}, '') = ${personId})`,
				matches
			)
		)
		.orderBy(...(theirs ? [theirs] : []), sql`${conversation.lastMessageAt} desc nulls last`)
		// One sender can have several chats: the extra leaves room to drop the repeats.
		.limit(LINKABLE * 2);

	const found = new Map<string, Linkable>();
	for (const { identity, lastAt, lastText } of rows) {
		if (found.has(identity.id)) continue;
		found.set(identity.id, {
			identityId: identity.id,
			channel: identity.channel as Channel,
			name: identity.name || identity.handle,
			...(writable(identity) && { handle: identity.handle }),
			text: previewText(lastText),
			...(lastAt && { lastAt }),
			...(identity.confirmed && identity.contactId && { contactId: identity.contactId })
		});
	}
	return [...found.values()].slice(0, LINKABLE);
}

/**
 * Matches again straight away, after you changed someone's numbers or usernames, and says
 * which chats that newly linked to them.
 */
export async function rematch(
	db: Db,
	ownerId: string,
	personId: string
): Promise<{ added: Linked[]; changed: boolean }> {
	const before = new Set((await linkedTo(db, ownerId, personId)).map((l) => l.identityId));
	// Matching writes on contacts, and a screen holding the old copy could not save over it.
	const changed = await linkHandles(db, ownerId);
	return {
		added: (await linkedTo(db, ownerId, personId)).filter((l) => !before.has(l.identityId)),
		changed
	};
}

/**
 * Your "this is not them". The handle comes off the contact too, or it would link straight
 * back, and it is not linked or suggested by itself again.
 */
export async function unlink(
	db: Db,
	ownerId: string,
	{ identityId, personId }: { identityId: string; personId: string }
): Promise<boolean> {
	const [row] = await db.select().from(channelIdentity).where(where(ownerId, identityId));
	if (!row || !row.confirmed || row.contactId !== personId) return false;
	const stored = await load(db, ownerId);
	const person = stored.people.find((p) => p.id === personId);
	if (person && writable(row) && isOn(person, row)) {
		const identities = person.identities.filter(
			(i) => !(i.channel === row.channel && sameHandle(i.handle, row.normalised))
		);
		if (identities.length && !identities.some((i) => i.preferred)) {
			identities[0] = { ...identities[0], preferred: true };
		}
		if (!(await savePerson(db, ownerId, { ...person, identities }, stored.versions))) return false;
	}
	await set(db, ownerId, row.id, {
		contactId: null,
		confirmed: false,
		onContact: false,
		candidates: [],
		rejected: [...new Set([...row.rejected, personId])]
	});
	return true;
}

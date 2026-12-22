/**
 * Looking people up on one network the owner picked, to start a chat with someone who is not a
 * saved contact. Only asks (a GET); the words typed go to the source and nowhere else, and are
 * never logged or kept. A result that is a saved contact is said to be one, so the screen shows
 * the contact and the do-not-contact and archived checks apply.
 */
import { eq } from 'drizzle-orm';
import { displayName } from '../contact.ts';
import { NEW_CHAT, ownerOf, strangerAddress, typedAddress, type Address } from '../newChat.ts';
import type { Channel, Person } from '../types.ts';
import type { MessageReader } from './backend/index.ts';
import type { Db } from './db/index.ts';
import { person } from './db/schema.ts';
import { personSchema } from './records.ts';

export type Found = {
	name: string;
	phone?: string;
	username?: string;
	/** The saved contact this is, if there is one. */
	personId?: string;
	/** Why they cannot be written to, when they are a contact who must not be. */
	refused?: string;
};

export type FoundPeople = {
	/** The network knows these. */
	people: Found[];
	/** What was typed, if it is a number or username that this network takes. */
	typed?: Found;
	/** Whether the network could be asked at all. */
	searched: boolean;
};

export const FEWEST = 2;

export async function savedPeople(db: Db, ownerId: string): Promise<Person[]> {
	const rows = await db.select().from(person).where(eq(person.ownerId, ownerId));
	return rows.map((r) => personSchema.parse(r.data));
}

/** Names the contact when the address is one, and stops those who must not be written to. */
export function describeFound(
	saved: Person[],
	channel: Channel,
	name: string,
	address: Address
): Found {
	const who = ownerOf(saved, address, channel);
	const refused = who?.doNotContact
		? `${displayName(who)} is marked do not contact.`
		: who?.archivedAt
			? `${displayName(who)} is archived.`
			: undefined;
	return {
		name: who ? displayName(who) : name,
		...address,
		...(who && { personId: who.id }),
		...(refused && { refused })
	};
}

export async function findPeople(
	db: Db,
	ownerId: string,
	reader: Pick<MessageReader, 'accounts' | 'find'>,
	accountId: string,
	query: string
): Promise<FoundPeople> {
	const account = (await reader.accounts()).find((a) => a.accountId === accountId);
	const { channel } = account ?? {};
	if (!account || !channel || !NEW_CHAT[channel]) return { people: [], searched: false };
	const asked = query.trim();
	if (asked.length < FEWEST) return { people: [], searched: !!reader.find };
	const saved = await savedPeople(db, ownerId);

	const typedAt = typedAddress(channel, asked);
	const typed =
		typedAt && describeFound(saved, channel, typedAt.phone ?? `@${typedAt.username}`, typedAt);

	let found: Found[] = [];
	if (reader.find) {
		try {
			found = (await reader.find(accountId, asked))
				.filter((p) => !p.isSelf)
				.flatMap((p) => {
					const address = strangerAddress(channel, {
						name: '',
						phone: p.phoneNumber,
						username: p.username
					});
					if (!address) return [];
					const name = p.fullName?.trim() || p.username || p.phoneNumber || 'Someone';
					return [describeFound(saved, channel, name, address)];
				});
		} catch {
			found = [];
		}
	}
	// A typed number the network also returned is shown once.
	const seen = new Set<string>();
	const people = found.filter((p) => {
		const key = p.phone ?? p.username!.toLowerCase();
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
	const same =
		typed && people.some((p) => (p.phone ?? p.username) === (typed.phone ?? typed.username));
	return { people, ...(typed && !same && { typed }), searched: !!reader.find };
}

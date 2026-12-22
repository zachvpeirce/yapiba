/**
 * Google's side of the contact sync: reading a record and writing it back. The merge and the
 * matching are shared (`contacts-sync.ts`). Pure; no network and no database.
 * See docs/GOOGLE_SYNC.md.
 */
import {
	CHAT_KEYS,
	chatChannel,
	chatKey,
	phoneKey,
	type Agreed,
	type ChatId,
	type ExternalContact,
	type Field,
	type Synced
} from './contacts-sync.ts';
import type { Labelled } from './contact.ts';
import { fromGoogle, main, type GooglePerson } from './google.ts';

/** Hidden marker on a contact, so it is recognised again after a failed save or a new database. */
export const CLIENT_KEY = 'yapibaId';

/** Our field to Google's, as used in `updatePersonFields`. */
export const GOOGLE_FIELD = {
	name: 'names',
	nickname: 'nicknames',
	phones: 'phoneNumbers',
	emails: 'emailAddresses',
	addresses: 'addresses',
	organizations: 'organizations',
	urls: 'urls',
	labels: 'memberships',
	birthday: 'birthdays',
	googleNote: 'biographies',
	chatIds: 'userDefined'
} as const satisfies Record<Field, keyof GooglePerson>;

function chatIdsOf(person: GooglePerson): ChatId[] {
	const found = (person.userDefined ?? []).flatMap((u) => {
		const channel = chatChannel(u.key);
		const value = u.value?.trim();
		return channel && value ? [{ channel, value }] : [];
	});
	return [...new Map(found.map((c) => [chatKey(c), c])).values()];
}

/** What a Google record says. `groups` maps the user's own labels: resource name to name. */
export function fromRecord(person: GooglePerson, groups: Record<string, string>): Agreed {
	const phones = person.phoneNumbers ?? [];
	// What was last set on the contact itself, which a linked profile can outrank as `primary`.
	const set = phones.find(
		(p) => p.metadata?.sourcePrimary && p.metadata.source?.type !== 'PROFILE'
	);
	const first = set ?? main(phones);
	return {
		...fromGoogle(person, groups).fields,
		chatIds: chatIdsOf(person),
		mainPhone: phoneKey(first?.canonicalForm || first?.value || '')
	};
}

type Raw = Record<string, unknown>;

/** Reuses Google's own item for a value, so what we do not model survives. */
function keep<Ours, Theirs extends object>(
	ours: Ours[],
	theirs: Theirs[] | undefined,
	matches: (a: Ours, b: Theirs) => boolean,
	write: (a: Ours) => Raw
): Raw[] {
	const left = [...(theirs ?? [])];
	return ours.map((item) => {
		const index = left.findIndex((t) => matches(item, t));
		const found = index < 0 ? {} : left.splice(index, 1)[0];
		return { ...found, ...write(item) };
	});
}

const drop = <T extends object>(item: T | undefined, ...keys: string[]) =>
	Object.fromEntries(Object.entries(item ?? {}).filter(([k]) => !keys.includes(k)));

/** Replaces the main item of a field we only hold one of, keeping any others. */
function replaceMain<T extends { metadata?: { primary?: boolean } }>(
	list: T[] | undefined,
	value: Raw | undefined
): Raw[] {
	const current = main(list);
	const others = (list ?? []).filter((i) => i !== current) as Raw[];
	return value ? [value, ...others] : others;
}

const writeLabelled = (i: Labelled): Raw => ({ value: i.value, type: i.type });

/**
 * The body for creating or updating a contact. Google replaces every field listed, so each
 * one starts from the record as Google sent it. `groupIds` maps label name to resource name.
 */
export function toGoogle(
	record: GooglePerson,
	wanted: Synced,
	fields: Field[],
	groups: Record<string, string>,
	personId: string,
	/** The key of the number to make primary, when you chose one. */
	mainPhone?: string
): Raw {
	const body: Raw = {};
	const groupIds = Object.fromEntries(Object.entries(groups).map(([id, name]) => [name, id]));

	for (const field of fields) {
		switch (field) {
			case 'name': {
				const n = wanted.name;
				const old = drop(
					main(record.names),
					'unstructuredName',
					'displayName',
					'displayNameLastFirst'
				);
				const parts = [n.prefix, n.given, n.middle, n.family, n.suffix];
				body.names = parts.some(Boolean)
					? [
							{
								...old,
								honorificPrefix: n.prefix,
								givenName: n.given,
								middleName: n.middle,
								familyName: n.family,
								honorificSuffix: n.suffix
							}
						]
					: [];
				break;
			}
			case 'nickname':
				body.nicknames = replaceMain(
					record.nicknames,
					wanted.nickname ? { ...main(record.nicknames), value: wanted.nickname } : undefined
				);
				break;
			case 'phones':
				body.phoneNumbers = keep(
					wanted.phones,
					record.phoneNumbers,
					(a, b) => a.value === b.value,
					writeLabelled
				);
				break;
			case 'emails':
				body.emailAddresses = keep(
					wanted.emails,
					record.emailAddresses,
					(a, b) => a.value === b.value,
					writeLabelled
				);
				break;
			case 'urls':
				body.urls = keep(wanted.urls, record.urls, (a, b) => a.value === b.value, writeLabelled);
				break;
			case 'addresses':
				body.addresses = keep(
					wanted.addresses,
					record.addresses,
					(a, b) => a.formatted === b.formattedValue,
					(a) => ({ formattedValue: a.formatted, type: a.type })
				);
				break;
			case 'organizations': {
				const old = record.organizations ?? [];
				body.organizations = wanted.organizations
					.filter((o) => o.name || o.title || o.department)
					.map((o, index) => ({
						...old[index],
						name: o.name,
						title: o.title,
						department: o.department
					}));
				break;
			}
			case 'birthday': {
				const b = wanted.birthday;
				body.birthdays = b
					? [
							{
								...drop(main(record.birthdays), 'text'),
								date: { year: b.year ?? 0, month: b.month, day: b.day }
							}
						]
					: [];
				break;
			}
			case 'googleNote':
				body.biographies = wanted.googleNote
					? [
							{
								contentType: 'TEXT_PLAIN',
								...main(record.biographies),
								value: wanted.googleNote
							}
						]
					: [];
				break;
			case 'labels': {
				const mine = new Set(Object.keys(groups));
				// Google's own groups (My Contacts, starred) are left as they are.
				const system = (record.memberships ?? []).filter(
					(m) => !mine.has(m.contactGroupMembership?.contactGroupResourceName ?? '')
				);
				const chosen = [...new Set(wanted.labels)].flatMap((name) =>
					groupIds[name]
						? [{ contactGroupMembership: { contactGroupResourceName: groupIds[name] } }]
						: []
				);
				// A contact outside "My Contacts" is hidden from the main list, and one in no
				// group at all is refused.
				const home = system.length
					? []
					: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/myContacts' } }];
				body.memberships = [...home, ...system, ...chosen];
				break;
			}
			case 'chatIds': {
				const others = (record.userDefined ?? []).filter((u) => !chatChannel(u.key));
				const chats = keep(
					wanted.chatIds,
					record.userDefined?.filter((u) => chatChannel(u.key)),
					(a, b) => a.channel === chatChannel(b.key) && a.value === b.value?.trim(),
					(c) => ({ key: CHAT_KEYS[c.channel], value: c.value })
				);
				body.userDefined = [...others, ...chats];
				break;
			}
		}
	}

	if (mainPhone) {
		const phones = (body.phoneNumbers ?? record.phoneNumbers ?? []) as Raw[];
		body.phoneNumbers = phones.map((p) => {
			const number = phoneKey(String(p.canonicalForm || p.value || ''));
			return {
				...p,
				// `primary` is Google's to set; `sourcePrimary` is how one is chosen.
				metadata: {
					...drop(p.metadata as Raw | undefined, 'primary'),
					sourcePrimary: number === mainPhone
				}
			};
		});
	}

	body.clientData = [
		...(record.clientData ?? []).filter((c) => c.key !== CLIENT_KEY),
		{ key: CLIENT_KEY, value: personId }
	];
	return body;
}

export const markedPersonId = (record: GooglePerson) =>
	record.clientData?.find((c) => c.key === CLIENT_KEY)?.value;

/** A stored record in the shape every provider answers with. */
export function toExternal(
	record: GooglePerson,
	groups: Record<string, string>,
	deleted = false
): ExternalContact {
	const { mainPhone, ...fields } = fromRecord(record, groups);
	return {
		id: record.resourceName!,
		fields,
		mainPhone,
		personId: markedPersonId(record),
		previousIds: record.metadata?.previousResourceNames,
		...(deleted && { deleted }),
		raw: record
	};
}

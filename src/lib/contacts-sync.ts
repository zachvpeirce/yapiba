/**
 * What every contact provider shares. A provider only reads and writes its own address book;
 * matching, merging, the preview and "Same person?" are the same for all of them.
 * Pure; no network and no database: the people and links come from a `SyncHost`.
 */
import { displayName, emptyContact, type ContactFields, type Labelled } from './contact.ts';
import type { Db } from './server/db/index.ts';
import { internationalNumber } from './dialling.ts';
import { general } from './general.ts';
import { DEFAULT_TIERS } from './tiers.ts';
import type { Channel, Person, Tier } from './types.ts';

export type ProviderId = 'google' | 'carddav' | 'vcard';

export type ChatId = { channel: Channel; value: string };

/** Everything the two sides share. Tier, notes, "about" and the rest of Yapiba's own are not here. */
export type Synced = ContactFields & { chatIds: ChatId[] };

export type Field = keyof Synced;

/** One contact as a provider has it. */
export type ExternalContact = {
	/** The provider's own name for it, the same from one pull to the next. */
	id: string;
	fields: Synced;
	/**
	 * The digits of the number chosen as the main one there, or '' when none is. Left out by a
	 * provider that cannot say.
	 */
	mainPhone?: string;
	/** Yapiba's marker, read back from a contact it wrote before. */
	personId?: string;
	/** Gone from the address book. `fields` is then what it last held. */
	deleted?: boolean;
	/** Ids this contact had before the provider merged or renamed it. */
	previousIds?: string[];
	/** The provider's own record, so what Yapiba does not read survives being written back. */
	raw: unknown;
};

/** Something to write to the address book. There is no way to ask for a removal. */
export type ContactChange =
	| { kind: 'create'; personId: string; fields: Synced }
	| {
			kind: 'update';
			personId: string;
			contact: ExternalContact;
			fields: Synced;
			/** Only these are written; the rest of the record is left as it is. */
			changed: Field[];
			/** The digits of the number to make the main one, when the owner chose one. */
			mainPhone?: string;
	  };

/**
 * What became of one change. `saved` is the contact as the provider now holds it. 'stale' means
 * it changed there since the pull, so it is merged again next time. 'refused' is this contact
 * only; anything that should stop the whole run is thrown.
 */
export type Pushed = { ok: true; saved: ExternalContact } | { ok: false; why: 'stale' | 'refused' };

export interface ContactProvider {
	id: ProviderId;
	/** Every contact the address book holds, and those known to have gone from it. */
	pull(db: Db, ownerId: string): Promise<ExternalContact[]>;
	/**
	 * Absent for a provider that can only be read. Answers in the order asked. Never deletes
	 * anything in the address book.
	 */
	push?(db: Db, ownerId: string, changes: ContactChange[]): Promise<Pushed[]>;
}

/** Chat IDs kept as custom fields in an address book. SMS and Email are already phones and emails. */
export const CHAT_KEYS: Partial<Record<Channel, string>> = {
	WhatsApp: 'WhatsApp ID',
	Instagram: 'Instagram ID',
	Messenger: 'Messenger ID',
	Signal: 'Signal ID',
	Telegram: 'Telegram ID'
};

export const chatChannel = (key = ''): Channel | undefined => {
	const wanted = key.trim().toLowerCase();
	return (Object.entries(CHAT_KEYS) as [Channel, string][]).find(
		([, k]) => k.toLowerCase() === wanted
	)?.[0];
};

export const chatKey = (c: ChatId) => `${c.channel}\n${c.value}`;

/**
 * A contact as the provider has it. `mainPhone` is kept apart from the fields: it follows only a
 * choice made on one side, never the provider's automatic pick.
 */
export type Agreed = Synced & { mainPhone?: string };

export const FIELDS: Field[] = [
	'name',
	'nickname',
	'phones',
	'emails',
	'addresses',
	'organizations',
	'urls',
	'labels',
	'birthday',
	'googleNote',
	'chatIds'
];

export const emptySynced = (): Synced => ({ ...emptyContact(), chatIds: [] });

/** What Yapiba says. Unchecked name-only matches are not sent to an address book. */
export function fromPerson(p: Person): Synced {
	return {
		name: p.name,
		nickname: p.nickname,
		phones: p.phones,
		emails: p.emails,
		addresses: p.addresses,
		organizations: p.organizations,
		urls: p.urls,
		labels: p.labels,
		birthday: p.birthday,
		googleNote: p.googleNote,
		chatIds: p.identities
			.filter((i) => i.confirmed && CHAT_KEYS[i.channel])
			.map((i) => ({ channel: i.channel, value: i.handle.trim() }))
	};
}

const text = (v: string | undefined) => v ?? '';
const labelled = (list: Labelled[]) => list.map((i) => [i.value, text(i.type)]);

/** Compares meaning, so a missing value and an empty one are the same. */
const MEANING: { [K in Field]: (v: Synced[K]) => unknown } = {
	name: (n) => [n.prefix, n.given, n.middle, n.family, n.suffix].map(text),
	nickname: text,
	phones: labelled,
	emails: labelled,
	urls: labelled,
	addresses: (list) => list.map((a) => [a.formatted, text(a.type)]),
	organizations: (list) =>
		list.map((o) => [o.name, o.title, o.department].map(text)).filter((o) => o.some(Boolean)),
	labels: (list) => [...new Set(list)].sort(),
	birthday: (b) => (b ? [b.month, b.day, b.year ?? 0] : null),
	googleNote: text,
	chatIds: (list) => [...new Set(list.map(chatKey))].sort()
};

export function same<K extends Field>(field: K, a: Synced[K], b: Synced[K]): boolean {
	const meaning = MEANING[field] as (v: Synced[K]) => unknown;
	return JSON.stringify(meaning(a)) === JSON.stringify(meaning(b));
}

export const differing = (a: Synced, b: Synced): Field[] =>
	FIELDS.filter((field) => !same(field, a[field], b[field]));

/** Lists of separate things keep what each side added and drop what each side removed. */
function mergeSet<T>(base: T[], local: T[], remote: T[], key: (item: T) => string): T[] {
	const had = new Set(base.map(key));
	const here = new Set(local.map(key));
	const there = new Set(remote.map(key));
	return [
		...remote.filter((i) => here.has(key(i)) || !had.has(key(i))),
		...local.filter((i) => !had.has(key(i)) && !there.has(key(i)))
	];
}

/**
 * Three-way merge against what both sides had after the last sync. Changed on one side:
 * that side wins. Changed on both: the address book wins. For a first link pass an empty `base`, so
 * a value only one side has is kept.
 */
export function merge(base: Synced, local: Synced, remote: Synced): Synced {
	const result = { ...remote };
	const take = <K extends Field>(field: K) => {
		const onlyHere =
			!same(field, local[field], base[field]) && same(field, remote[field], base[field]);
		if (onlyHere) result[field] = local[field];
	};
	for (const field of FIELDS) take(field);
	result.labels = mergeSet(base.labels, local.labels, remote.labels, (l) => l);
	result.chatIds = mergeSet(base.chatIds, local.chatIds, remote.chatIds, chatKey);
	return result;
}

/** Puts merged values on a person. Tier, notes, "about" and the rest are not touched. */
export function applyToPerson(p: Person, merged: Synced, newId: () => string): Person {
	const now = fromPerson(p);
	const next: Person = { ...p };
	const copy = <K extends Exclude<Field, 'chatIds'>>(field: K) => {
		if (!same(field, now[field], merged[field])) {
			(next as unknown as Synced)[field] = merged[field];
		}
	};
	for (const field of FIELDS) if (field !== 'chatIds') copy(field);

	if (!same('chatIds', now.chatIds, merged.chatIds)) {
		const wanted = new Map(merged.chatIds.map((c) => [chatKey(c), c]));
		const identities = p.identities.flatMap((i) => {
			if (!CHAT_KEYS[i.channel]) return [i];
			const key = chatKey({ channel: i.channel, value: i.handle.trim() });
			// Written in the address book counts as checked. An unchecked guess otherwise stays as it was.
			if (wanted.delete(key)) return [{ ...i, confirmed: true }];
			return i.confirmed ? [] : [i];
		});
		for (const c of wanted.values()) {
			identities.push({
				id: newId(),
				channel: c.channel,
				handle: c.value,
				preferred: false,
				confirmed: true
			});
		}
		if (identities.length && !identities.some((i) => i.preferred)) {
			identities[0] = { ...identities[0], preferred: true };
		}
		next.identities = identities;
	}
	return next;
}

const numberOf = (p: Labelled) => phoneKey(p.e164 || p.value);

/**
 * What to do about the main number, given the copy last agreed (`base`). Changed in the address
 * book: `here` is the number to take. Otherwise, one you chose that is not the main one there:
 * `there` is its key, to send. A number not on the contact there is never added for this.
 */
export function mainPhoneChange(
	base: Agreed,
	person: Person,
	remote: Agreed
): { here?: Labelled; there?: string } {
	const marked = base.phones.find((p) => p.primary) ?? base.phones[0];
	const was = base.mainPhone ?? (marked ? numberOf(marked) : '');
	const now = remote.mainPhone ?? '';
	if (was && now && was !== now) {
		return { here: remote.phones.find((p) => numberOf(p) === now) };
	}
	const mine = phoneKey(person.mainNumber ?? '');
	const there = mine && mine !== now && remote.phones.some((p) => numberOf(p) === mine);
	return there ? { there: mine } : {};
}

/** Takes the address book's new main number as the main one here. */
export function applyMainPhone(p: Person, chosen: Labelled): Person {
	const key = numberOf(chosen);
	return {
		...p,
		mainNumber: chosen.e164 || chosen.value,
		phones: p.phones.map((n) => ({ ...n, primary: numberOf(n) === key }))
	};
}

/** A person made from a contact seen for the first time. */
export function newPerson(
	id: string,
	contact: Synced,
	newId: () => string,
	tier = DEFAULT_TIERS.imported
): Person {
	const blank: Person = {
		...emptyContact(),
		id,
		// The tier you chose for imports: by default one with no nudges.
		tier,
		about: '',
		identities: [],
		notes: []
	};
	return applyToPerson(blank, contact, newId);
}

/**
 * What two ways of writing one number have in common: its digits with the country code. A number
 * written without one is read in the owner's phone country; with none set, as it stands.
 */
export function phoneKey(value: string): string {
	const full = internationalNumber(value, general().phoneCountry) ?? value;
	const digits = full.replace(/\D/g, '');
	return digits.length >= 7 ? digits : '';
}

const matchKeys = (c: ContactFields) => [
	...c.phones.flatMap((p) => phoneKey(p.e164 || p.value) || []).map((k) => `tel:${k}`),
	...c.emails.map((e) => `mail:${e.value.trim().toLowerCase()}`)
];

export type Question = { personId: string; externalId: string };

export type LinkPlan = {
	link: Question[];
	/** Contacts to add here. */
	add: string[];
	/** People to add to the address book. */
	create: string[];
	/** Possibly the same person; nothing happens to either until you say. */
	ask: Question[];
};

/** What you answered: the contact that is the same person, or 'new' for nobody. */
export type Decisions = Record<string, string>;

/**
 * Pairs up the people and contacts not linked yet. Only a phone number or email shared by
 * exactly one of each links on its own. A name alone, or anything ambiguous, asks.
 */
export function planLinks(
	people: Person[],
	contacts: Pick<ExternalContact, 'id' | 'fields' | 'personId'>[],
	decisions: Decisions = {}
): LinkPlan {
	const plan: LinkPlan = { link: [], add: [], create: [], ask: [] };
	const freePeople = new Map(people.map((p) => [p.id, p]));
	const freeContacts = new Map(contacts.map((c) => [c.id, c]));
	const link = (personId: string, externalId: string) => {
		plan.link.push({ personId, externalId });
		freePeople.delete(personId);
		freeContacts.delete(externalId);
	};

	for (const c of contacts) {
		const id = c.personId;
		if (id && freePeople.has(id) && freeContacts.has(c.id)) link(id, c.id);
	}
	for (const [personId, externalId] of Object.entries(decisions)) {
		if (freePeople.has(personId) && freeContacts.has(externalId)) link(personId, externalId);
	}

	const index = <T>(items: T[], keys: (item: T) => string[]) => {
		const map = new Map<string, Set<T>>();
		for (const item of items) {
			for (const key of keys(item)) map.set(key, (map.get(key) ?? new Set()).add(item));
		}
		return map;
	};
	const open = () => [...freePeople.values()].filter((p) => decisions[p.id] !== 'new');
	const byKey = index([...freeContacts.values()], (c) => matchKeys(c.fields));
	const peopleByKey = index(open(), matchKeys);

	for (const p of open()) {
		const hits = new Set(matchKeys(p).flatMap((k) => [...(byKey.get(k) ?? [])]));
		const [only] = hits;
		if (hits.size !== 1 || !freeContacts.has(only.id)) continue;
		const rivals = new Set(matchKeys(only.fields).flatMap((k) => [...(peopleByKey.get(k) ?? [])]));
		if (rivals.size === 1) link(p.id, only.id);
	}

	const nameOf = (c: ContactFields) => displayName(c).trim().toLowerCase();
	const held = new Set<string>();
	for (const p of open()) {
		const keys = new Set(matchKeys(p));
		const maybe = [...freeContacts.values()].find(
			(c) =>
				!held.has(c.id) &&
				(nameOf(c.fields) === nameOf(p) || matchKeys(c.fields).some((k) => keys.has(k)))
		);
		if (!maybe) continue;
		plan.ask.push({ personId: p.id, externalId: maybe.id });
		held.add(maybe.id);
		freePeople.delete(p.id);
	}

	plan.add = [...freeContacts.keys()].filter((r) => !held.has(r));
	plan.create = [...freePeople.values()].filter((p) => !p.archivedAt).map((p) => p.id);
	return plan;
}

/** Every different item from both, in the order given. */
function union<T>(a: T[], b: T[], key: (item: T) => string): T[] {
	const seen = new Set(a.map(key));
	return [...a, ...b.filter((i) => !seen.has(key(i)) && seen.add(key(i)))];
}

/**
 * How two records that have never been synced are put together. 'theirs': the address book wins
 * wherever both say something. 'combine': the same, but lists keep the entries of both. 'fill':
 * only adds: what is already here stays, and the other side fills the gaps.
 */
export type FirstLink = 'theirs' | 'combine' | 'fill';

export function firstMerge(local: Synced, remote: Synced, how: FirstLink): Synced {
	const merged = merge(emptySynced(), local, remote);
	if (how === 'theirs') return merged;
	if (how === 'fill') {
		for (const field of FIELDS) {
			if (!same(field, local[field], emptySynced()[field])) {
				(merged as Record<Field, unknown>)[field] = local[field];
			}
		}
	}
	const number = (p: Labelled) => phoneKey(p.e164 || p.value) || p.value;
	const address = (a: { formatted: string }) => a.formatted.trim().toLowerCase();
	merged.phones = union(local.phones, remote.phones, number);
	merged.emails = union(local.emails, remote.emails, (e) => e.value.trim().toLowerCase());
	merged.urls = union(local.urls, remote.urls, (u) => u.value.trim());
	merged.addresses = union(local.addresses, remote.addresses, address);
	merged.organizations = union(local.organizations, remote.organizations, (o) =>
		JSON.stringify([o.name, o.title, o.department].map((v) => v ?? ''))
	);
	merged.labels = union(local.labels, remote.labels, (l) => l);
	merged.chatIds = union(local.chatIds, remote.chatIds, chatKey);
	return merged;
}

export type Report = {
	/** Contacts added here. */
	added: number;
	/** People matched to a contact they already had. */
	linked: number;
	updatedHere: number;
	/** Contacts changed in the address book. */
	updatedThere: number;
	/** People added to the address book. */
	created: number;
	archived: number;
	failed: number;
	ask: (Question & { person: string; contact: string; hint: string })[];
};

export class TooManyRemoved extends Error {
	// Spelt out: `auth:reset` runs on plain Node, which cannot strip a parameter property.
	readonly count: number;

	constructor(count: number, where = 'the address book') {
		super(
			`${count} linked contacts are missing from ${where}, so nothing was changed. ` +
				'Check that the right account is connected.'
		);
		this.count = count;
	}
}

/**
 * Stops a pull that would archive most people, as with the wrong account. A provider calls this
 * before it writes down what it read.
 */
export function checkRemovals(removing: number, linked: number, where?: string) {
	if (removing > 5 && removing > linked / 5) throw new TooManyRemoved(removing, where);
}

/** A person and the contact they are linked to. */
export type SyncLink = {
	externalId: string;
	personId: string;
	/** What both sides last agreed on. Null until they have. */
	base: Agreed | null;
};

/** Where a run keeps the people and links. */
export type SyncHost = {
	people: Person[];
	links: SyncLink[];
	/** The tier the owner chose for imported contacts. */
	importedTier: Tier;
	/** 'changed' when someone else saved the person meanwhile; the next run picks it up. */
	keep(person: Person): Promise<'saved' | 'changed' | 'invalid'>;
	/** Adds or replaces the link for this contact. */
	link(link: SyncLink): Promise<void>;
};

export type SyncOptions = {
	db: Db;
	ownerId: string;
	/** Answers to "Same person?". */
	decisions?: Decisions;
	/** Count what would happen, changing nothing on either side. */
	preview?: boolean;
	firstLink: FirstLink;
	/** The same contact must always get the same id, so a repeated run cannot copy it. */
	newPersonId: (externalId: string) => string;
};

const agreedOf = (c: ExternalContact): Agreed => ({ ...c.fields, mainPhone: c.mainPhone });

/**
 * Reconciles what a provider pulled with the people here. A person is saved before the address
 * book is written, and the agreed copy (`base`) only moves once both are done, so a run that
 * stops halfway is finished by the next one.
 */
export async function syncContacts(
	host: SyncHost,
	provider: ContactProvider,
	externals: ExternalContact[],
	{ db, ownerId, decisions = {}, preview = false, firstLink, newPersonId }: SyncOptions
): Promise<Report> {
	const newId = () => crypto.randomUUID();
	const report: Report = {
		added: 0,
		linked: 0,
		updatedHere: 0,
		updatedThere: 0,
		created: 0,
		archived: 0,
		failed: 0,
		ask: []
	};
	const people = new Map(host.people.map((p) => [p.id, p]));
	const contacts = new Map(externals.map((c) => [c.id, c]));
	const links = new Map(host.links.map((l) => [l.externalId, l]));
	const writable = !!provider.push;

	async function keep(person: Person): Promise<boolean> {
		const result = await host.keep(person);
		if (result === 'invalid') report.failed++;
		if (result !== 'saved') return false;
		people.set(person.id, person);
		return true;
	}

	async function link(next: SyncLink) {
		links.set(next.externalId, next);
		await host.link(next);
	}

	/** One change at a time, so each link is written down before the next is sent. */
	async function send(change: ContactChange): Promise<ExternalContact | undefined> {
		const [result] = await provider.push!(db, ownerId, [change]);
		if (result.ok) return result.saved;
		if (result.why === 'refused') report.failed++;
	}

	/** After a write, what the address book returns is the truth, including how it tidied values. */
	async function settle(person: Person, saved: ExternalContact) {
		const agreed = agreedOf(saved);
		await link({ externalId: saved.id, personId: person.id, base: agreed });
		if (differing(fromPerson(person), agreed).length) {
			await keep(applyToPerson(person, agreed, newId));
		}
	}

	for (const l of [...links.values()]) {
		if (!contacts.get(l.externalId)?.deleted || !l.base) continue;
		const person = people.get(l.personId);
		if (person && !person.archivedAt) {
			report.archived++;
			if (preview || !(await keep({ ...person, archivedAt: new Date() }))) continue;
		}
		if (!preview) await link({ ...l, base: null });
	}

	const taken = new Set([...links.values()].map((l) => l.personId));
	const free = externals.filter((c) => !c.deleted && !links.has(c.id));
	const plan = planLinks(
		[...people.values()].filter((p) => !taken.has(p.id)),
		free,
		decisions
	);

	report.ask = plan.ask.map(({ personId, externalId }) => {
		const { fields } = contacts.get(externalId)!;
		return {
			personId,
			externalId,
			person: displayName(people.get(personId)!),
			contact: displayName(fields),
			hint: fields.phones[0]?.value ?? fields.emails[0]?.value ?? ''
		};
	});

	const pairs: (SyncLink & { fresh: boolean })[] = [
		...[...links.values()]
			.filter((l) => contacts.has(l.externalId) && !contacts.get(l.externalId)!.deleted)
			.map((l) => ({ ...l, fresh: false })),
		...plan.link.map((q) => ({ ...q, base: null, fresh: true }))
	];
	for (const { externalId, personId, base: agreed, fresh } of pairs) {
		const person = people.get(personId);
		if (!person) continue;
		const contact = contacts.get(externalId)!;
		const remote = agreedOf(contact);
		const local = fromPerson(person);
		const base = agreed ?? emptySynced();
		const merged = agreed ? merge(agreed, local, remote) : firstMerge(local, remote, firstLink);
		const mainPhone = mainPhoneChange(base, person, remote);
		let next = applyToPerson(person, merged, newId);
		if (mainPhone.here) next = applyMainPhone(next, mainPhone.here);
		const changesHere =
			differing(local, fromPerson(next)).length > 0 || next.mainNumber !== person.mainNumber;
		const changed = writable ? differing(remote, merged) : [];
		const there = writable ? mainPhone.there : undefined;
		const writes = changed.length > 0 || !!there;

		if (fresh) report.linked++;
		if (preview) {
			if (changesHere) report.updatedHere++;
			if (writes) report.updatedThere++;
			continue;
		}
		if (changesHere) {
			if (!(await keep(next))) continue;
			report.updatedHere++;
		}
		if (!writes) {
			// The main number counts too, or a change to it would be taken again next time.
			if (fresh || mainPhone.here || differing(base, remote).length) {
				await link({ externalId, personId, base: remote });
			}
			continue;
		}
		// Claim the link first, so a failed write is retried rather than matched again.
		if (fresh) await link({ externalId, personId, base: null });
		const saved = await send({
			kind: 'update',
			personId,
			contact,
			fields: merged,
			changed,
			mainPhone: there
		});
		if (saved) {
			report.updatedThere++;
			await settle(next, saved);
		}
	}

	for (const externalId of plan.add) {
		report.added++;
		if (preview) continue;
		const { fields } = contacts.get(externalId)!;
		const id = newPersonId(externalId);
		if (!people.has(id) && !(await keep(newPerson(id, fields, newId, host.importedTier)))) {
			report.added--;
			continue;
		}
		await link({ externalId, personId: id, base: fields });
	}

	for (const personId of writable ? plan.create : []) {
		const person = people.get(personId)!;
		const fields = fromPerson(person);
		if (!differing(emptySynced(), fields).length) continue;
		if (preview) {
			report.created++;
			continue;
		}
		const saved = await send({ kind: 'create', personId, fields });
		if (saved) {
			report.created++;
			await settle(person, saved);
		}
	}

	return report;
}

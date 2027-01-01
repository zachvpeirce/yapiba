/**
 * A contact as the profile shows and edits it: one row for each way to reach them, and a copy
 * of their fields that changes nothing until Save. Pure; tested in profileEdit.spec.ts.
 *
 * Numbers and addresses live in two places: the contact's own `phones` and `emails`, and a
 * handle for each app in `identities`. One on both is shown once for each app, and not again
 * on its own.
 */
import type { Labelled } from './contact.ts';
import { e164, looksLikeNumber, username } from './handles.ts';
import {
	birthdayParts,
	birthdayProblem,
	chooseMainNumber,
	readBirthday,
	type BirthdayParts
} from './people.ts';
import type { ChannelIdentity, Person } from './types.ts';

/** The kinds of row that are not an app. An '@' cannot begin a channel name. */
export const CONTACT_KINDS = {
	'@phone': 'Phone',
	'@email': 'Email',
	'@website': 'Website',
	'@address': 'Address'
} as const;
export type ContactKind = keyof typeof CONTACT_KINDS;

export const isContactKind = (kind: string): kind is ContactKind => kind in CONTACT_KINDS;
export const isApp = (kind: string) => kind !== '' && !isContactKind(kind);

export type Way = {
	key: string;
	/** A channel, one of CONTACT_KINDS, or '' until chosen. */
	kind: string;
	value: string;
	label: string;
	preferred: boolean;
	/** The app handle it was, with the value it had then. */
	identity?: ChannelIdentity;
	/** Which entry of the contact's own list it is, for a row that is not an app. */
	at?: number;
	removed?: boolean;
	/** You chose the kind, so typing no longer changes it. */
	picked?: boolean;
};

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** What a typed value looks like, where it can only be one thing. */
export const guessKind = (value: string): ContactKind | '' =>
	EMAIL.test(value.trim()) ? '@email' : looksLikeNumber(value.trim()) ? '@phone' : '';

/** Two spellings of one number or name compare equal. */
export function valueKey(value: string): string {
	const text = value.trim();
	if (looksLikeNumber(text)) return e164(text) || text.replace(/\D/g, '');
	return username(text);
}

const LISTS = [
	{ field: 'phones', kind: '@phone' },
	{ field: 'emails', kind: '@email' },
	{ field: 'urls', kind: '@website' }
] as const;

const numberOf = (entry: Labelled) => entry.e164 || entry.value;

/** An empty row, to be filled in. */
export const blankWay = (key: string): Way => ({
	key,
	kind: '',
	value: '',
	label: '',
	preferred: false
});

/** A row you added, not yet on the contact. */
export const isNewRow = (way: Way) => !way.identity && way.at === undefined;

function relabel(entry: Labelled, label: string): Labelled {
	const type = label.trim();
	if (type === (entry.type ?? '')) return entry;
	const { type: _was, ...rest } = entry;
	return type ? { ...rest, type } : rest;
}

/** A different value: what Google worked out about the old one no longer holds. */
function revalue(entry: Labelled, value: string): Labelled {
	if (value.trim() === entry.value) return entry;
	const { e164: _was, ...rest } = entry;
	return { ...rest, value: value.trim() };
}

export function toWays(who: Person): Way[] {
	const entries = [...who.phones, ...who.emails];
	const labelFor = (value: string) =>
		entries.find((e) => valueKey(numberOf(e)) === valueKey(value))?.type ?? '';
	const ways: Way[] = who.identities.map((identity) => ({
		key: identity.id,
		kind: identity.channel,
		value: identity.handle,
		label: labelFor(identity.handle),
		preferred: identity.preferred,
		identity: { ...identity }
	}));
	// An unchecked guess does not stand in for the number you have.
	const covered = new Set(who.identities.filter((i) => i.confirmed).map((i) => valueKey(i.handle)));
	for (const { field, kind } of LISTS) {
		who[field].forEach((entry, at) => {
			if (field !== 'urls' && covered.has(valueKey(numberOf(entry)))) return;
			const way = { kind, value: entry.value, label: entry.type ?? '', preferred: false };
			ways.push({ key: `${field}-${at}`, at, ...way });
		});
	}
	who.addresses.forEach((entry, at) => {
		const way = { kind: '@address', value: entry.formatted, label: entry.type ?? '' };
		ways.push({ key: `addresses-${at}`, at, preferred: false, ...way });
	});
	return ways;
}

export type Reach = Pick<
	Person,
	'identities' | 'phones' | 'emails' | 'urls' | 'addresses' | 'mainNumber'
>;

/**
 * The contact's lists as the rows leave them. `who` is the contact the rows were made from.
 * A number stays on the contact when its app rows are removed, and goes with its own row. An
 * email address goes with the last row that has it, the address being the channel.
 */
export function fromWays(who: Person, ways: Way[], newId: () => string): Reach {
	const live = ways.filter((w) => !w.removed && w.value.trim() && w.kind);
	const identities: ChannelIdentity[] = live
		.filter((w) => isApp(w.kind))
		.map((w) => ({
			id: w.identity?.id ?? newId(),
			channel: w.kind,
			handle: w.value.trim(),
			preferred: w.preferred,
			confirmed: w.identity?.confirmed ?? true
		}));
	const chosen = identities.find((i) => i.preferred) ?? identities[0];
	for (const i of identities) i.preferred = i === chosen;

	const [phones, emails, urls] = LISTS.map(({ field, kind }) => {
		const out: Labelled[] = [];
		// A website is not a way an app reaches them, so only its own row keeps it.
		const holds = (w: Way) => w.kind === kind || (field !== 'urls' && isApp(w.kind));

		who[field].forEach((entry, at) => {
			const was = valueKey(numberOf(entry));
			const own = ways.find((w) => w.kind && w.key === `${field}-${at}`);
			const apps = ways.filter(
				(w) => field !== 'urls' && w.identity && valueKey(w.identity.handle) === was
			);
			const same = live.find((w) => holds(w) && valueKey(w.value) === was);
			const gone = !!own && (own.removed || !own.value.trim());
			if (own && !gone && own.kind === kind) {
				out.push(relabel(revalue(entry, own.value), own.label));
			} else if (same && !gone) {
				const labelled = apps.find((w) => w.label.trim() !== (entry.type ?? '')) ?? same;
				out.push(relabel(entry, labelled.label));
			} else if (!own) {
				// Held by app rows only: it follows one that was corrected.
				const guess = field === 'phones' ? '@phone' : '@email';
				const moved = apps.find((w) => !w.removed && guessKind(w.value) === guess);
				if (moved) out.push(relabel(revalue(entry, moved.value), moved.label));
				// Taking an app away does not take their number.
				else if (!apps.length || field === 'phones') out.push(entry);
			}
		});
		for (const w of live) {
			// Its own rows are dealt with above; one moved here from another kind is new here.
			if (w.kind !== kind || w.key === `${field}-${w.at}`) continue;
			if (out.some((e) => valueKey(numberOf(e)) === valueKey(w.value))) continue;
			const type = w.label.trim();
			out.push({ value: w.value.trim(), ...(type && { type }) });
		}
		return out;
	});

	const addresses = live
		.filter((w) => w.kind === '@address')
		.map((w) => {
			const type = w.label.trim();
			return { formatted: w.value.trim(), ...(type && { type }) };
		});

	const numbers = [...phones.map(numberOf), ...identities.map((i) => i.handle)].map(valueKey);
	const main = who.mainNumber;
	return {
		identities,
		phones,
		emails,
		urls,
		addresses,
		mainNumber: main && numbers.includes(valueKey(main)) ? main : undefined
	};
}

export type ProfileDraft = {
	given: string;
	family: string;
	nickname: string;
	labels: string;
	company: string;
	jobTitle: string;
	tier: string;
	birthday: BirthdayParts;
	about: string;
	/** '' is "as your rules say". */
	keepInTouch: string;
	noReplies: boolean;
	doNotContact: boolean;
	googleNote: string;
	ways: Way[];
};

export function draftOf(who: Person): ProfileDraft {
	return {
		given: who.name.given ?? '',
		family: who.name.family ?? '',
		nickname: who.nickname ?? '',
		labels: who.labels.join(', '),
		company: who.organizations[0]?.name ?? '',
		jobTitle: who.organizations[0]?.title ?? '',
		tier: who.tier,
		birthday: birthdayParts(who.birthday),
		about: who.about,
		keepInTouch: who.keepInTouchDays === undefined ? '' : String(who.keepInTouchDays),
		noReplies: !!who.noReplies,
		doNotContact: !!who.doNotContact,
		googleNote: who.googleNote ?? '',
		ways: toWays(who)
	};
}

const differs = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b);

/** Rows you added and left empty do not count as a change. */
const filled = (draft: ProfileDraft) => ({
	...draft,
	ways: draft.ways.filter((w) => !isNewRow(w) || w.value.trim())
});

export const isChanged = (draft: ProfileDraft, base: Person) =>
	differs(filled(draft), draftOf(base));

/** Why this cannot be saved yet, in words for the screen. */
export function draftProblem(draft: ProfileDraft): string | undefined {
	const untyped = draft.ways.find((w) => !w.removed && !w.kind && w.value.trim());
	if (untyped) return `Choose a type for ${untyped.value.trim()}.`;
	const birthday = birthdayProblem(draft.birthday);
	if (birthday) return `Birthday: ${birthday}`;
}

/**
 * Writes onto the contact only what you changed since `base`, the contact as it was when you
 * started, so anything that arrived meanwhile stays. Returns what each changed field was.
 */
export function applyDraft(
	who: Person,
	base: Person,
	draft: ProfileDraft,
	newId: () => string
): Partial<Person> {
	const was = draftOf(base);
	const changed = (...keys: (keyof ProfileDraft)[]) => keys.some((k) => differs(draft[k], was[k]));
	const next: Partial<Person> = {};

	if (changed('given', 'family')) {
		next.name = {
			...who.name,
			given: draft.given.trim() || undefined,
			family: draft.family.trim() || undefined
		};
	}
	if (changed('nickname')) next.nickname = draft.nickname.trim() || undefined;
	if (changed('labels')) {
		next.labels = draft.labels
			.split(',')
			.map((l) => l.trim())
			.filter(Boolean);
	}
	if (changed('company', 'jobTitle')) {
		const [first, ...others] = who.organizations;
		const org = {
			...first,
			name: draft.company.trim() || undefined,
			title: draft.jobTitle.trim() || undefined
		};
		next.organizations = org.name || org.title || org.department ? [org, ...others] : others;
	}
	if (changed('tier')) next.tier = draft.tier;
	if (changed('birthday')) next.birthday = readBirthday(draft.birthday) ?? undefined;
	if (changed('about')) next.about = draft.about;
	if (changed('keepInTouch')) {
		next.keepInTouchDays = draft.keepInTouch === '' ? undefined : Number(draft.keepInTouch);
	}
	if (changed('noReplies')) next.noReplies = draft.noReplies || undefined;
	if (changed('doNotContact')) next.doNotContact = draft.doNotContact || undefined;
	if (changed('googleNote'))
		next.googleNote = draft.googleNote.trim() ? draft.googleNote : undefined;

	const reach = changed('ways') ? fromWays(base, draft.ways, newId) : undefined;
	if (reach) {
		// Linked or synced while you were typing: kept, or it would count as removed.
		const had = new Set(base.identities.map((i) => i.id));
		for (const i of who.identities) {
			if (!had.has(i.id)) reach.identities.push({ ...i, preferred: !reach.identities.length });
		}
		for (const { field } of LISTS) {
			const known = new Set([...base[field], ...reach[field]].map((e) => valueKey(numberOf(e))));
			reach[field].push(...who[field].filter((e) => !known.has(valueKey(numberOf(e)))));
		}
		const places = new Set([...base.addresses, ...reach.addresses].map((a) => a.formatted));
		reach.addresses.push(...who.addresses.filter((a) => !places.has(a.formatted)));
		Object.assign(next, reach);
	}

	const before = Object.fromEntries(
		Object.keys(next).map((key) => [key, who[key as keyof Person]])
	) as Partial<Person>;
	const preferred = next.identities?.find((i) => i.preferred);
	const moved = preferred && preferred.id !== who.identities.find((i) => i.preferred)?.id;
	Object.assign(who, next);
	if (moved) {
		before.mainNumber = 'mainNumber' in before ? before.mainNumber : who.mainNumber;
		before.phones ??= who.phones.map((p) => ({ ...p }));
		chooseMainNumber(who, preferred.handle, preferred.channel);
	}
	return before;
}

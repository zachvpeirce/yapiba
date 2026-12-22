/**
 * vCard files and records (RFC 6350, and the 3.0 and 2.1 still in use). A card is kept as its
 * properties, so writing one back leaves everything Yapiba does not read where it was.
 */
import { createHash } from 'node:crypto';
import { displayName, type Labelled } from '../contact.ts';
import {
	CHAT_KEYS,
	chatChannel,
	chatKey,
	emptySynced,
	fromPerson,
	phoneKey,
	syncContacts,
	type ChatId,
	type ContactProvider,
	type Decisions,
	type ExternalContact,
	type Field,
	type Report,
	type Synced
} from '../contacts-sync.ts';
import { contactsHost, inTurn, linkStore } from './contacts-host.ts';
import type { Db } from './db/index.ts';
import { load } from './records.ts';

export type Prop = {
	/** `Titem1` in `item1.TEL`: ties a property to its custom label. */
	group?: string;
	name: string;
	/** As written, such as `TYPE=home`, or a bare `HOME` in 2.1. */
	params: string[];
	/** Still escaped. */
	value: string;
};

export type Card = Prop[];

/** Splits on a separator that is neither escaped with a backslash nor inside quotes. */
function split(text: string, separator: string, quotes = false): string[] {
	const parts = [''];
	let quoted = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (c === '\\' && !quotes) parts[parts.length - 1] += c + (text[++i] ?? '');
		else if (c === '"' && quotes) {
			quoted = !quoted;
			parts[parts.length - 1] += c;
		} else if (c === separator && !quoted) parts.push('');
		else parts[parts.length - 1] += c;
	}
	return parts;
}

const unescape = (text: string) =>
	text.replace(/\\(.)/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

const escape = (text: string) =>
	text
		.replace(/\\/g, '\\\\')
		.replace(/\r\n|\r|\n/g, '\\n')
		.replace(/([,;])/g, '\\$1');

function parseLine(line: string): Prop | undefined {
	let quoted = false;
	let colon = -1;
	for (let i = 0; i < line.length && colon < 0; i++) {
		if (line[i] === '"') quoted = !quoted;
		else if (line[i] === ':' && !quoted) colon = i;
	}
	if (colon < 1) return;
	const [head, ...params] = split(line.slice(0, colon), ';', true);
	const dot = head.lastIndexOf('.');
	return {
		...(dot > 0 && { group: head.slice(0, dot) }),
		name: head
			.slice(dot + 1)
			.trim()
			.toUpperCase(),
		params,
		value: line.slice(colon + 1)
	};
}

/** The values a parameter holds. A bare parameter, as in 2.1, is a type. */
function paramValues(prop: Prop, name: string): string[] {
	return prop.params.flatMap((p) => {
		const equals = p.indexOf('=');
		const key = equals < 0 ? 'TYPE' : p.slice(0, equals).toUpperCase();
		if (key !== name) return [];
		return split(p.slice(equals + 1), ',', true).map((v) => v.replace(/^"|"$/g, ''));
	});
}

const isQuotedPrintable = (prop: Prop) =>
	[...paramValues(prop, 'ENCODING'), ...paramValues(prop, 'TYPE')].some(
		(v) => v.toUpperCase() === 'QUOTED-PRINTABLE'
	);

export function parseCards(text: string): Card[] {
	const lines: string[] = [];
	for (const line of text.replace(/^\u{FEFF}/u, '').split(/\r\n|\r|\n/)) {
		if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += line.slice(1);
		else lines.push(line);
	}
	const cards: Card[] = [];
	let card: Card | undefined;
	let depth = 0;
	for (let i = 0; i < lines.length; i++) {
		const prop = parseLine(lines[i]);
		if (!prop) continue;
		// 2.1 carries on a quoted-printable value with a trailing "=" instead of folding.
		if (isQuotedPrintable(prop)) {
			while (prop.value.endsWith('=') && i + 1 < lines.length) {
				prop.value = prop.value.slice(0, -1) + lines[++i];
			}
		}
		const isCard = prop.value.trim().toUpperCase() === 'VCARD';
		if (prop.name === 'BEGIN' && isCard) {
			if (depth++ === 0) card = [];
		} else if (prop.name === 'END' && isCard) {
			if (--depth === 0 && card) cards.push(card);
			depth = Math.max(depth, 0);
		} else if (depth === 1) card?.push(prop);
	}
	return cards;
}

/** Lines longer than 75 bytes are folded, never inside a character. */
function fold(line: string): string {
	let out = '';
	let width = 0;
	for (const c of line) {
		const size = Buffer.byteLength(c);
		if (width + size > 75) {
			out += '\r\n ';
			width = 1;
		}
		out += c;
		width += size;
	}
	return out;
}

export function writeCardText(card: Card): string {
	// One property is one line. A value written as it is, such as a web address, must not be able
	// to end its line and start another.
	const lines = card.map((p) => {
		const line = [(p.group ? `${p.group}.` : '') + p.name, ...p.params].join(';') + ':' + p.value;
		return fold(line.replace(/[\r\n]/g, ''));
	});
	return ['BEGIN:VCARD', ...lines, 'END:VCARD', ''].join('\r\n');
}

/** The value as text, whatever it was encoded in. Still escaped. */
function decoded(prop: Prop): string {
	if (!isQuotedPrintable(prop)) return prop.value;
	const bytes: number[] = [];
	for (let i = 0; i < prop.value.length; i++) {
		const hex = prop.value[i] === '=' ? prop.value.slice(i + 1, i + 3) : '';
		if (/^[0-9a-f]{2}$/i.test(hex)) {
			bytes.push(parseInt(hex, 16));
			i += 2;
		} else bytes.push(...Buffer.from(prop.value[i]));
	}
	try {
		return new TextDecoder(paramValues(prop, 'CHARSET')[0] || 'utf-8').decode(
			new Uint8Array(bytes)
		);
	} catch {
		return Buffer.from(bytes).toString('utf8');
	}
}

const textOf = (prop: Prop) => unescape(decoded(prop)).trim();
const partsOf = (prop: Prop) => split(decoded(prop), ';').map((p) => unescape(p).trim());
const listOf = (prop: Prop) =>
	split(decoded(prop), ',')
		.map((v) => unescape(v).trim())
		.filter(Boolean);

const named = (card: Card, name: string) => card.filter((p) => p.name === name);
const first = (card: Card, name: string) => {
	const prop = named(card, name)[0];
	return prop ? textOf(prop) : '';
};

/** Type words that say nothing about which of someone's numbers this is. */
const PLAIN_TYPES = ['voice', 'pref', 'internet', 'x-internet'];
const TYPE_NAMES: Record<string, string> = { cell: 'mobile' };

const types = (prop: Prop) => paramValues(prop, 'TYPE').map((t) => t.toLowerCase());

/** Apple's custom label, which is tied to its property by the group. */
const LABEL = 'X-ABLABEL';

function typeOf(card: Card, prop: Prop): string | undefined {
	const label = prop.group && card.find((p) => p.group === prop.group && p.name === LABEL);
	// Apple writes its own labels as _$!<Other>!$_.
	if (label) {
		const text = textOf(label);
		const apple = /^_\$!<(.*)>!\$_$/.exec(text);
		return (apple ? apple[1].toLowerCase() : text) || undefined;
	}
	const [type] = types(prop).filter((t) => !PLAIN_TYPES.includes(t));
	return type && (TYPE_NAMES[type] ?? type);
}

/** Lower is more preferred; 101 when not preferred at all. */
const preference = (prop: Prop) =>
	Number(paramValues(prop, 'PREF')[0]) || (types(prop).includes('pref') ? 1 : 101);

const valueOf = (prop: Prop) =>
	prop.name === 'TEL' ? textOf(prop).replace(/^tel:/i, '') : textOf(prop);

function labelled(card: Card, name: 'TEL' | 'EMAIL' | 'URL'): Labelled[] {
	const props = named(card, name).filter(valueOf);
	const best = Math.min(101, ...props.map(preference));
	const main = best > 100 ? undefined : props.find((p) => preference(p) === best);
	return props.map((p) => {
		const value = valueOf(p);
		const type = typeOf(card, p);
		return {
			value,
			...(type && { type }),
			...(p === main && { primary: true }),
			...(name === 'TEL' && value.startsWith('+') && { e164: `+${value.replace(/\D/g, '')}` })
		};
	});
}

function formatted(prop: Prop): string {
	const label = paramValues(prop, 'LABEL')[0];
	if (label) return unescape(label);
	const [box, extended, street, city, region, code, country] = partsOf(prop);
	const town = [city, [region, code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
	return [box, extended, street, town, country].filter(Boolean).join(', ');
}

function birthday(card: Card): Synced['birthday'] {
	const prop = named(card, 'BDAY')[0];
	const found = prop && /^(\d{4}|--)-?(\d\d)-?(\d\d)/.exec(textOf(prop));
	if (!found) return;
	const [, year, month, day] = found;
	const unknown = year === '--' || paramValues(prop, 'X-APPLE-OMIT-YEAR').length > 0;
	if (+month < 1 || +month > 12 || +day < 1 || +day > 31) return;
	return { month: +month, day: +day, ...(!unknown && { year: +year }) };
}

/** A chat ID written by Yapiba, or an instant-messaging address another app wrote. */
function chatOf(prop: Prop): ChatId | undefined {
	const service =
		prop.name === 'X-YAPIBA-CHAT'
			? paramValues(prop, 'CHANNEL')[0]
			: prop.name === 'IMPP'
				? paramValues(prop, 'X-SERVICE-TYPE')[0]
				: '';
	const channel = service ? chatChannel(`${service} ID`) : undefined;
	const value = textOf(prop).replace(/^x-apple:/i, '');
	return channel && value ? { channel, value } : undefined;
}

/** Google's own groups, which its export lists among the labels. */
const SYSTEM_LABELS = ['myContacts', 'starred'];

export function readCard(card: Card): Synced {
	const n = named(card, 'N')[0];
	const [family, given, middle, prefix, suffix] = n ? partsOf(n) : [];
	const titles = named(card, 'TITLE').map(textOf);
	const orgs = named(card, 'ORG').map(partsOf);
	const organizations = Array.from({ length: Math.max(orgs.length, titles.length) }, (_, i) => {
		const [name, ...rest] = orgs[i] ?? [];
		const department = rest.filter(Boolean).join(', ');
		return {
			...(name && { name }),
			...(titles[i] && { title: titles[i] }),
			...(department && { department })
		};
	}).filter((o) => Object.keys(o).length);

	let name: Synced['name'] = Object.fromEntries(
		Object.entries({ prefix, given, middle, family, suffix }).filter(([, v]) => v)
	);
	const whole = first(card, 'FN');
	// A company's card has its name in FN and nothing in N.
	if (!Object.keys(name).length && whole && whole !== organizations[0]?.name) {
		name = { given: whole };
	}

	const chats = card.flatMap((p) => chatOf(p) ?? []);
	const nickname = first(card, 'NICKNAME');
	const note = first(card, 'NOTE');
	const born = birthday(card);
	return {
		name,
		...(nickname && { nickname }),
		phones: labelled(card, 'TEL'),
		emails: labelled(card, 'EMAIL'),
		urls: labelled(card, 'URL'),
		addresses: named(card, 'ADR').flatMap((p) => {
			const address = formatted(p);
			const type = typeOf(card, p);
			return address ? [{ formatted: address, ...(type && { type }) }] : [];
		}),
		organizations,
		labels: [
			...new Set(
				named(card, 'CATEGORIES')
					.flatMap(listOf)
					.filter((l) => !SYSTEM_LABELS.includes(l))
			)
		],
		...(born && { birthday: born }),
		...(note && { googleNote: note }),
		chatIds: [...new Map(chats.map((c) => [chatKey(c), c])).values()]
	};
}

/** Yapiba's marker, so a card it wrote is recognised again. */
const MARKER = 'X-YAPIBA-ID';

export const cardUid = (card: Card) => first(card, 'UID');
export const cardPersonId = (card: Card) => first(card, MARKER) || undefined;

/** The digits of the preferred number, or '' when none is preferred. */
export function cardMainPhone(card: Card): string {
	const main = labelled(card, 'TEL').find((p) => p.primary);
	return main ? phoneKey(main.value) : '';
}

const prop = (name: string, value: string, params: string[] = [], group?: string): Prop => ({
	...(group && { group }),
	name,
	params,
	value
});

const PROPERTY = { phones: 'TEL', emails: 'EMAIL', urls: 'URL' } as const;

/** Parameters that are not about which type it is. */
const untyped = (params: string[]) =>
	params.filter((p) => p.includes('=') && !/^(TYPE|ENCODING|CHARSET)=/i.test(p));

const KNOWN_TYPES = ['home', 'work', 'other', 'mobile', 'fax', 'pager', 'main'];

/** The type as parameters and, when it is the owner's own word, a label beside it. */
function typed(card: Card, type: string | undefined, group: string | undefined) {
	const lower = type?.toLowerCase() ?? '';
	if (!type || KNOWN_TYPES.includes(lower)) {
		const params = type ? [`TYPE=${lower === 'mobile' ? 'cell' : lower}`] : [];
		return { params, group, label: undefined };
	}
	let n = 1;
	while (!group && card.some((p) => p.group === `item${n}`)) n++;
	const tied = group ?? `item${n}`;
	return { params: [], group: tied, label: prop(LABEL, escape(type), [], tied) };
}

/**
 * Swaps the properties of one kind for the wanted ones, keeping each property whose value is
 * still wanted, with everything written on it.
 */
function replace<T extends { type?: string; primary?: boolean }>(
	card: Card,
	name: string,
	wanted: T[],
	same: (old: Prop, item: T) => boolean,
	write: (item: T) => string
): Card {
	const left = named(card, name);
	const made: Card = [];
	/** Groups whose old label goes. */
	const stale = new Set<string>();
	for (const item of wanted) {
		const index = left.findIndex((old) => same(old, item));
		const old = index < 0 ? undefined : left.splice(index, 1)[0];
		if (old && (typeOf(card, old) ?? '').toLowerCase() === (item.type?.toLowerCase() ?? '')) {
			made.push(old);
			continue;
		}
		if (old?.group) stale.add(old.group);
		const { params, group, label } = typed([...card, ...made], item.type, old?.group);
		const kept = untyped(old?.params ?? []);
		// A new property says it is the preferred one; an old one keeps what it said.
		const pref = old ? types(old).includes('pref') : item.primary;
		const all = [...kept, ...params, ...(pref ? ['TYPE=pref'] : [])];
		made.push(prop(name, old ? old.value : write(item), all, group));
		if (label) made.push(label);
	}
	for (const old of left) if (old.group) stale.add(old.group);
	const rest = card.filter(
		(p) => p.name !== name && !(p.name === LABEL && p.group && stale.has(p.group))
	);
	return [...rest, ...made];
}

/** Takes out every property of these names and puts the new ones at the end. */
const set = (card: Card, names: string[], props: Prop[]) => [
	...card.filter((p) => !names.includes(p.name)),
	...props
];

function preferred(card: Card, key: string): Card {
	const four = first(card, 'VERSION') === '4.0';
	return card.map((p) => {
		if (p.name !== 'TEL') return p;
		const params = p.params.flatMap((param) => {
			if (/^PREF(=|$)/i.test(param)) return [];
			if (!/^TYPE=/i.test(param)) return [param];
			const rest = split(param.slice(5).replace(/^"|"$/g, ''), ',').filter(
				(t) => t.toLowerCase() !== 'pref'
			);
			return rest.length ? [`TYPE=${rest.join(',')}`] : [];
		});
		if (phoneKey(valueOf(p)) === key) params.push(four ? 'PREF=1' : 'TYPE=pref');
		return { ...p, params };
	});
}

export type WriteOptions = {
	personId: string;
	/** The key of the number to mark preferred, when the owner chose one. */
	mainPhone?: string;
};

/**
 * `card` with the fields in `changed` rewritten from `fields`. Pass an empty card to make a
 * new one, with every field that has something in it.
 */
export function writeCard(
	card: Card,
	fields: Synced,
	changed: Field[],
	{ personId, mainPhone }: WriteOptions
): Card {
	let out: Card = card.length ? [...card] : [prop('VERSION', '3.0'), prop('UID', escape(personId))];
	const four = first(out, 'VERSION') === '4.0';

	for (const field of changed) {
		switch (field) {
			case 'name': {
				const n = fields.name;
				const parts = [n.family, n.given, n.middle, n.prefix, n.suffix];
				out = set(out, ['N', 'FN'], [prop('N', parts.map((p) => escape(p ?? '')).join(';'))]);
				break;
			}
			case 'nickname':
				out = set(
					out,
					['NICKNAME'],
					fields.nickname ? [prop('NICKNAME', escape(fields.nickname))] : []
				);
				break;
			case 'phones':
			case 'emails':
			case 'urls': {
				const name = PROPERTY[field];
				out = replace(
					out,
					name,
					fields[field],
					(old, item) => valueOf(old) === item.value,
					// A web address is not text, so its commas stay as they are.
					(item) => (name === 'URL' ? item.value : escape(item.value))
				);
				break;
			}
			case 'addresses':
				out = replace(
					out,
					'ADR',
					fields.addresses,
					(old, item) => formatted(old) === item.formatted,
					(item) => `;;${escape(item.formatted)};;;;`
				);
				break;
			case 'organizations':
				out = set(
					out,
					['ORG', 'TITLE'],
					fields.organizations.flatMap((o) => [
						prop('ORG', [o.name, o.department].map((p) => escape(p ?? '')).join(';')),
						prop('TITLE', escape(o.title ?? ''))
					])
				);
				break;
			case 'labels': {
				const system = named(out, 'CATEGORIES')
					.flatMap(listOf)
					.filter((l) => SYSTEM_LABELS.includes(l));
				const all = [...system, ...fields.labels];
				out = set(
					out,
					['CATEGORIES'],
					all.length ? [prop('CATEGORIES', all.map(escape).join(','))] : []
				);
				break;
			}
			case 'birthday': {
				const b = fields.birthday;
				const two = (n: number) => String(n).padStart(2, '0');
				let line: Prop | undefined;
				if (b) {
					const day = `${two(b.month)}-${two(b.day)}`;
					if (b.year) line = prop('BDAY', `${b.year}-${day}`);
					else if (four) line = prop('BDAY', `--${two(b.month)}${two(b.day)}`);
					// 3.0 has no way to leave the year out; this is Apple's, which others read.
					else line = prop('BDAY', `1604-${day}`, ['X-APPLE-OMIT-YEAR=1604']);
				}
				out = set(out, ['BDAY'], line ? [line] : []);
				break;
			}
			case 'googleNote':
				out = set(
					out,
					['NOTE'],
					fields.googleNote ? [prop('NOTE', escape(fields.googleNote))] : []
				);
				break;
			case 'chatIds':
				out = [
					...out.filter((p) => !chatOf(p) && p.name !== 'X-YAPIBA-CHAT'),
					...fields.chatIds
						.filter((c) => CHAT_KEYS[c.channel])
						.map((c) => prop('X-YAPIBA-CHAT', escape(c.value), [`CHANNEL=${c.channel}`]))
				];
				break;
		}
	}

	if (mainPhone) out = preferred(out, mainPhone);
	// Every card must have a full name.
	if (!named(out, 'FN').length) out.push(prop('FN', escape(displayName(fields))));
	return set(out, [MARKER], [prop(MARKER, escape(personId))]);
}

/** Fields with something in them. */
export const filledFields = (fields: Synced) =>
	(Object.keys(fields) as Field[]).filter((field) => {
		const value = fields[field];
		if (field === 'name') return Object.values(fields.name).some(Boolean);
		return Array.isArray(value) ? value.length > 0 : !!value;
	});

/** A new card for each contact, as one file. */
export function toVcardFile(contacts: { personId: string; fields: Synced }[]): string {
	return contacts
		.map(({ personId, fields }) =>
			writeCardText(writeCard([], fields, filledFields(fields), { personId }))
		)
		.join('');
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 24);

/** A card with nothing to know someone by is not worth a contact. */
const usable = (f: Synced) =>
	Object.values(f.name).some(Boolean) ||
	!!f.nickname ||
	f.phones.length + f.emails.length + f.organizations.length > 0;

export function fileContacts(text: string): ExternalContact[] {
	const seen = new Map<string, number>();
	return parseCards(text).flatMap((card) => {
		const fields = { ...emptySynced(), ...readCard(card) };
		if (!usable(fields)) return [];
		// A UID may be no more than a row number, so the name goes with it. Without one, what the
		// card says is what names it.
		const uid = cardUid(card);
		const base = uid
			? `${uid}:${hash(displayName(fields)).slice(0, 8)}`
			: hash(JSON.stringify(fields));
		const n = (seen.get(base) ?? 0) + 1;
		seen.set(base, n);
		return [{ id: n > 1 ? `${base}#${n}` : base, fields, personId: cardPersonId(card), raw: card }];
	});
}

/** The person id a card gets when it is added. The same card always gets the same one. */
export const filePersonId = (externalId: string) => `vcard-${hash(externalId)}`;

/** A file is read once and never written back to. */
export const vcardProvider = (contacts: ExternalContact[]): ContactProvider => ({
	id: 'vcard',
	pull: async () => contacts
});

export const MOST_CONTACTS = 10_000;

export class NotAContactFile extends Error {}

/**
 * Adds what a file holds. It only ever fills gaps: nothing already here is overwritten, and a
 * contact that might be someone already here waits for an answer.
 */
export function importVcards(
	db: Db,
	ownerId: string,
	text: string,
	{ preview = false, decisions = {} }: { preview?: boolean; decisions?: Decisions } = {}
): Promise<Report> {
	const contacts = fileContacts(text);
	if (!contacts.length) {
		throw new NotAContactFile('No contacts were found in that file. It should be a .vcf file.');
	}
	if (contacts.length > MOST_CONTACTS) {
		throw new NotAContactFile(
			`That file holds more than ${MOST_CONTACTS} contacts. Split it first.`
		);
	}
	return inTurn(ownerId, async () => {
		const host = await contactsHost(db, ownerId, await linkStore(db, ownerId, 'vcard'));
		// A card seen before is the same person still. One from another file says nothing here.
		const known = new Map(host.links.map((l) => [l.externalId, l.personId]));
		const here = new Set(host.people.map((p) => p.id));
		host.links = contacts.flatMap((c) => {
			const personId = known.get(c.id) ?? filePersonId(c.id);
			return here.has(personId) ? [{ externalId: c.id, personId, base: null }] : [];
		});
		// A preview writes nothing, and an import keeps every pairing for next time.
		const save = host.link;
		for (const l of preview ? [] : host.links) await save(l);
		return syncContacts(host, vcardProvider(contacts), contacts, {
			db,
			ownerId,
			preview,
			decisions,
			firstLink: 'fill',
			newPersonId: filePersonId
		});
	});
}

/** Everyone not archived, with the fields an address book holds and none of Yapiba's own. */
export async function exportVcards(db: Db, ownerId: string): Promise<string> {
	const { people } = await load(db, ownerId);
	return toVcardFile(
		people.filter((p) => !p.archivedAt).map((p) => ({ personId: p.id, fields: fromPerson(p) }))
	);
}

/** Contacts as CSV, with the column names Google Contacts uses, so other apps can read it. */
import { CHAT_KEYS, emptySynced, fromPerson, type Synced } from '../contacts-sync.ts';
import type { Db } from './db/index.ts';
import { load } from './records.ts';

type Columns = [name: string, value: string | undefined][];

/** Numbered columns, such as "Phone 1 - Value", one set for each item. */
const numbered = <T>(prefix: string, items: T[], parts: (item: T) => Columns): Columns =>
	items.flatMap((item, i) =>
		parts(item).map(([part, value]): Columns[number] => [`${prefix} ${i + 1} - ${part}`, value])
	);

const two = (n: number) => String(n).padStart(2, '0');

function columns(f: Synced): Columns {
	const b = f.birthday;
	const typed = (item: { type?: string; value: string }): Columns => [
		['Label', item.type],
		['Value', item.value]
	];
	return [
		['Name Prefix', f.name.prefix],
		['First Name', f.name.given],
		['Middle Name', f.name.middle],
		['Last Name', f.name.family],
		['Name Suffix', f.name.suffix],
		['Nickname', f.nickname],
		['Birthday', b && `${b.year ?? '-'}-${two(b.month)}-${two(b.day)}`],
		['Notes', f.googleNote],
		['Labels', f.labels.join(' ::: ')],
		...numbered('E-mail', f.emails, typed),
		...numbered('Phone', f.phones, typed),
		...numbered('Address', f.addresses, (a) => [
			['Label', a.type],
			['Formatted', a.formatted]
		]),
		// Google's export numbers these too.
		...numbered('Organization', f.organizations, (o) => [
			['Name', o.name],
			['Title', o.title],
			['Department', o.department]
		]),
		...numbered('Website', f.urls, typed),
		...numbered('Custom Field', f.chatIds, (c) => [
			['Label', CHAT_KEYS[c.channel]],
			['Value', c.value]
		])
	];
}

/**
 * Quoted where needed. A spreadsheet runs a cell that starts like a formula, so those get an
 * apostrophe; a phone number such as "+1 555 555 0100" is left as it is.
 */
function cell(value: string): string {
	const formula = /^[=@\t\r]/.test(value) || /^[+-](?![\d\s().-]*$)/.test(value);
	const safe = formula ? `'${value}` : value;
	return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

export function toCsv(contacts: Synced[]): string {
	const rows = contacts.map((c) => new Map(columns(c)));
	// Columns in the order of the fullest contact of each kind: all of one group stay together.
	const names = new Set<string>(columns(emptySynced()).map(([name]) => name));
	for (const row of rows) for (const name of row.keys()) names.add(name);
	const header = [...names].sort((a, b) => rank(a) - rank(b));
	const lines = [header, ...rows.map((row) => header.map((name) => row.get(name) ?? ''))];
	// The mark at the start is how Excel knows the file is UTF-8.
	return '\uFEFF' + lines.map((line) => line.map(cell).join(',') + '\r\n').join('');
}

const GROUPS = ['E-mail', 'Phone', 'Address', 'Organization', 'Website', 'Custom Field'];

/** Single columns first, then each group, by number. The sort keeps the parts in order. */
function rank(name: string): number {
	const found = /^(.+) (\d+) - /.exec(name);
	return found ? (GROUPS.indexOf(found[1]) + 1) * 100_000 + Number(found[2]) : 0;
}

/** Everyone not archived, with the same fields as the vCard export. */
export async function exportCsv(db: Db, ownerId: string): Promise<string> {
	const { people } = await load(db, ownerId);
	return toCsv(people.filter((p) => !p.archivedAt).map(fromPerson));
}

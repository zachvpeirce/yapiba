/**
 * How search matches, all of it in Postgres. Names are the most forgiving: the start of a word,
 * the middle of one, then a slip or a sound-alike. Messages and tasks are found by their words,
 * in any order, "mountain" for "mountains" included. See docs/SEARCH.md.
 */
import { sql, type SQL } from 'drizzle-orm';
import { searchTerms, startsWord } from '../search.ts';
import type { Db } from './db/index.ts';

/** A typed word. `guess`: nobody is called exactly this, so names spelt nearly so count too. */
export type Term = { text: string; guess: boolean };

/** How close a name is, lowest first: a whole word, the start of one, inside, a near spelling. */
export const WHOLE = 0;

/** The term as `search_text` writes words. One of nothing but punctuation stays as it is. */
const phrase = (text: string) =>
	sql`coalesce(nullif(btrim(search_text(${text}::text)), ''), search_plain(${text}::text))`;

const has = (haystack: SQL, needle: SQL) => sql`strpos(${haystack}, ${needle}) > 0`;
const atStart = (haystack: SQL, text: string) => has(haystack, sql`' ' || ${phrase(text)}`);
const asWord = (haystack: SQL, text: string) =>
	has(sql`${haystack} || ' '`, sql`' ' || ${phrase(text)} || ' '`);

const letters = (text: string) => /^\p{L}+$/u.test(text) && startsWord(text);
/** Long enough, and of letters, for a near spelling to be worth trying. */
const guessable = (text: string) => letters(text) && text.length >= 3;

/** One or two letters off, sounding the same, or sharing most of its parts. */
function near(names: SQL, text: string): SQL {
	const typed = sql`search_plain(${text}::text)`;
	const slips = sql.raw(text.length < 6 ? '1' : '2');
	// Short words are only a slip apart when they begin alike: "jon" for "john", not "sam" for "pam".
	const begins = text.length < 5 ? sql`and left(word, 1) = left(${typed}, 1)` : sql``;
	const sounds =
		text.length < 4
			? sql``
			: sql`or (length(word) >= 4 and word ~ '^[a-z]+$' and ${typed} ~ '^[a-z]+$'
				and dmetaphone(word) = dmetaphone(${typed}))`;
	const close = sql`exists (select 1 from regexp_split_to_table(btrim(${names}), ' ') word
		where length(word) between 2 and 60
		and ((levenshtein(${typed}, word) <= ${slips} ${begins}) ${sounds}))`;
	return text.length < 4 ? close : sql`(${close} or word_similarity(${typed}, ${names}) >= 0.6)`;
}

/** What someone is found by, each already in the shape of `search_text`, numbers as digits. */
export type Named = { names: SQL; other: SQL; digits: SQL };

/** How well a term fits them, or null. */
export function nameRank({ names, other, digits }: Named, { text, guess }: Term): SQL {
	const word = startsWord(text);
	const inside = !word || text.length >= 3;
	return sql`(case
		when ${asWord(names, text)} then ${sql.raw(String(WHOLE))}
		when ${atStart(names, text)} then 1
		when ${inside ? has(names, phrase(text)) : sql`false`} then 2
		when ${word ? atStart(other, text) : has(other, phrase(text))} then 2
		when ${/^\d{3,}$/.test(text) ? has(digits, sql`${text}::text`) : sql`false`} then 2
		when ${guess && guessable(text) ? near(names, text) : sql`false`} then 3
	end)`;
}

/**
 * Whether written words have the term: from the start of one, or another form of it
 * ("mountains"). No slips are forgiven here. `raw` is the text as stored, `said` its
 * `search_text` and `words` its English word forms.
 */
export function says({ raw, said, words }: { raw: SQL; said: SQL; words: SQL }, text: string): SQL {
	// The digits of a number, whatever is written between them.
	if (/^\d{7,}$/.test(text)) return sql`${raw} ~ ${[...text].join('[ ().-]*')}`;
	if (!startsWord(text)) return has(said, phrase(text));
	const forms = guessable(text)
		? sql`or ${words} @@ plainto_tsquery('english', search_plain(${text}::text))`
		: sql``;
	return sql`(${atStart(said, text)} ${forms})`;
}

/** A contact's own names, from `person p`. */
export const personName = sql`concat_ws(' ', p.data->'name'->>'given', p.data->'name'->>'middle',
	p.data->'name'->>'family', p.data->>'nickname')`;

/** The values of one field of one of a contact's lists, such as its email addresses. */
export const listed = (list: string, field: string) =>
	sql`array_to_string(array(select item->>${sql.raw(`'${field}'`)}
		from jsonb_array_elements(p.data->${sql.raw(`'${list}'`)}) item), ' ')`;

/** Numbers as bare digits, one word each, so one cannot run into the next. */
export const digitsOf = (...values: SQL[]) =>
	sql`array_to_string(array(select regexp_replace(n, '[^0-9 ]|(?<=[0-9]) (?=[0-9])', '', 'g')
		from unnest(array[${sql.join(values, sql`, `)}]) n), ' ')`;

/** Every number in a list of a contact's, each on its own. */
export const numbersOf = (list: string, field: string) =>
	sql`array_to_string(array(select regexp_replace(item->>${sql.raw(`'${field}'`)}, '[^0-9]', '', 'g')
		from jsonb_array_elements(p.data->${sql.raw(`'${list}'`)}) item), ' ')`;

/** A contact as search sees them. */
const person: Named = {
	names: sql`search_text(${personName})`,
	other: sql`search_text(concat_ws(' ', p.data->>'about', p.data->>'tier', p.data->>'labels',
		${listed('organizations', 'name')}, ${listed('emails', 'value')},
		${listed('identities', 'handle')}))`,
	digits: sql`concat_ws(' ', ${numbersOf('phones', 'value')}, ${numbersOf('phones', 'e164')},
		${numbersOf('identities', 'handle')})`
};

/** Rows of a query written by hand, which the two drivers hand back differently. */
async function rows<T>(db: Db, query: SQL): Promise<T[]> {
	const result: unknown = await db.execute(query);
	return (Array.isArray(result) ? result : (result as { rows: T[] }).rows) as T[];
}

const column = (name: 't', i: number) => sql.raw(`${name}${i}`);

/** The words typed, each saying whether a near spelling of a name may stand for it. */
export async function termsFor(db: Db, ownerId: string, query: string): Promise<Term[]> {
	const typed = searchTerms(query);
	const unsure = typed.filter(guessable);
	if (!unsure.length) return typed.map((text) => ({ text, guess: false }));
	// Is anyone, or any group, called exactly this?
	const [exact] = await rows<Record<string, boolean | null>>(
		db,
		sql`select ${sql.join(
			unsure.map((text, i) => sql`bool_or(${asWord(sql`names`, text)}) as ${column('t', i)}`),
			sql`, `
		)} from (
			select search_text(${personName}) as names from person p where p.owner_id = ${ownerId}
			union all select search_text(name) from channel_identity where owner_id = ${ownerId}
			union all select search_text(coalesce(title, '')) from conversation
				where owner_id = ${ownerId} and kind <> 'direct'
		) everyone`
	);
	return typed.map((text) => ({
		text,
		guess: unsure.includes(text) && !exact[`t${unsure.indexOf(text)}`]
	}));
}

export type Want = 'people' | 'tasks' | 'groups';
export type Found = {
	/** Closest first. */
	people: { id: string; rank: number }[];
	tasks: string[];
	groups: string[];
};

/** One part of every other search box. The Messages one is in `messages.ts`. */
export async function find(db: Db, ownerId: string, query: string, want: Want[]): Promise<Found> {
	const found: Found = { people: [], tasks: [], groups: [] };
	const terms = await termsFor(db, ownerId, query);
	if (!terms.length) return found;
	const every = (test: (term: Term, i: number) => SQL) => sql.join(terms.map(test), sql` and `);

	if (want.includes('people')) {
		found.people = await rows(
			db,
			sql`select id, greatest(${sql.join(
				terms.map((_, i) => column('t', i)),
				sql`, `
			)}) as rank from (
				select p.id, ${sql.join(
					terms.map((term, i) => sql`${nameRank(person, term)} as ${column('t', i)}`),
					sql`, `
				)} from person p where p.owner_id = ${ownerId} offset 0
			) ranked where ${every((_, i) => sql`${column('t', i)} is not null`)}
			order by rank, id`
		);
	}
	if (want.includes('tasks')) {
		// Its own words, or the name of who it is about.
		const words = sql`concat_ws(' ', t.data->>'title', t.data->>'reason')`;
		const text = {
			raw: words,
			said: sql`search_text(${words})`,
			words: sql`to_tsvector('english', search_plain(${words}))`
		};
		const matched = await rows<{ id: string }>(
			db,
			sql`select t.id from task t
				left join person p on p.owner_id = t.owner_id and p.id = t.data->>'personId'
				where t.owner_id = ${ownerId}
				and ${every((term) => sql`(${says(text, term.text)} or ${nameRank(person, term)} is not null)`)}`
		);
		found.tasks = matched.map((row) => row.id);
	}
	if (want.includes('groups')) {
		const title: Named = {
			names: sql`search_text(coalesce(title, ''))`,
			other: sql`''`,
			digits: sql`''`
		};
		const matched = await rows<{ id: string }>(
			db,
			sql`select id from conversation where owner_id = ${ownerId} and kind <> 'direct'
				and ${every((term) => sql`${nameRank(title, term)} is not null`)}`
		);
		found.groups = matched.map((row) => row.id);
	}
	return found;
}

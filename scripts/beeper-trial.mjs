#!/usr/bin/env node
/**
 * Read-only look at the Beeper running on this computer. See docs/MESSAGES.md.
 *
 *   node scripts/beeper-trial.mjs
 *
 * It only makes GET requests to 127.0.0.1, asks for the token and never saves it, and
 * prints counts, dates and field names. It never prints names, numbers, message text or ids.
 * Run it yourself: no agent should have the token.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

// Only the port can be changed (for testing). The host and method cannot.
const BASE = `http://127.0.0.1:${Number(process.env.BEEPER_TRIAL_PORT) || 23373}`;
const SAMPLE_CHATS = Number(process.env.SAMPLE_CHATS) || 20;
const MAX_PAGES = Number(process.env.MAX_PAGES) || 50;
const DAY = 24 * 60 * 60 * 1000;
const YEAR_AGO = Date.now() - 365 * DAY;
const MONTH_AGO = Date.now() - 30 * DAY;
/** Fingerprints (not ids) from the last run, kept outside the repository. */
const STATE_DIR = join(homedir(), '.config', 'yapiba');
const STATE_FILE = join(STATE_DIR, 'beeper-trial.json');

let token = '';

/** Our own errors are safe to print. Others might carry content, so only their kind is shown. */
class Stop extends Error {}

/** The only way this script talks to Beeper. `what` is a safe name for error messages. */
async function get(what, path, query = {}) {
	const url = new URL(path, BASE);
	if (url.origin !== BASE) throw new Stop(`Refused an unexpected address for ${what}.`);
	for (const [name, value] of Object.entries(query)) {
		if (value !== undefined) url.searchParams.set(name, value);
	}
	let response;
	try {
		response = await fetch(url, {
			method: 'GET',
			redirect: 'error',
			headers: token ? { Authorization: `Bearer ${token}` } : {},
			signal: AbortSignal.timeout(60_000)
		});
	} catch {
		throw new Stop(`No answer for ${what}. Is Beeper open, with its API switched on?`);
	}
	if (response.status === 401) throw new Stop('Beeper did not accept the token.');
	if (!response.ok) throw new Stop(`Beeper answered ${response.status} for ${what}.`);
	try {
		return await response.json();
	} catch {
		// The parser's own message would quote the answer.
		throw new Stop(`Beeper sent an unreadable answer for ${what}.`);
	}
}

function askToken() {
	const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
	const terminal = !!process.stdin.isTTY;
	const input = createInterface({ input: process.stdin, output: hidden, terminal });
	process.stdout.write('Paste the Beeper token (it stays hidden), then press Return: ');
	return new Promise((resolve) => {
		input.once('line', (line) => {
			// Before close(), which would otherwise answer with nothing first.
			resolve(line.trim());
			input.close();
		});
		input.once('close', () => resolve(''));
	}).finally(() => process.stdout.write('\n'));
}

const fingerprint = (text) => createHash('sha256').update(String(text)).digest('hex').slice(0, 24);
const day = (time) => (Number.isFinite(time) ? new Date(time).toISOString().slice(0, 10) : 'none');
/** Beeper's own labels only. Anything unexpected is not echoed. */
const label = (text) => (/^[A-Za-z0-9 _.\-/()]{1,40}$/.test(text ?? '') ? text : 'other');
const count = (tally, key) => (tally[key] = (tally[key] ?? 0) + 1);
const show = (tally) =>
	Object.entries(tally)
		.sort((a, b) => b[1] - a[1])
		.map(([key, n]) => `${key} ${n}`)
		.join(', ') || 'none';

function countFields(tally, object) {
	for (const [key, value] of Object.entries(object ?? {})) {
		const empty = value === null || value === '' || (Array.isArray(value) && !value.length);
		if (!empty && /^[A-Za-z_]{1,40}$/.test(key)) count(tally, key);
	}
}

async function allChats() {
	const chats = new Map();
	const seen = new Set();
	let cursor;
	do {
		const page = await get('the chat list', '/v1/chats', { cursor, limit: 200 });
		for (const chat of page.items ?? []) chats.set(chat.id, chat);
		cursor = page.hasMore ? page.oldestCursor : undefined;
		if (seen.has(cursor)) throw new Stop('The chat list repeated a page, so it was stopped.');
		if (cursor) seen.add(cursor);
	} while (cursor);
	return chats;
}

/** Spread across the whole list, newest to oldest, rather than only the busiest. */
function sample(list, size) {
	if (list.length <= size) return list;
	return Array.from({ length: size }, (_, i) => list[Math.floor((i * list.length) / size)]);
}

/**
 * Pages back through one chat. If Beeper says there is more but gives no usable cursor, it
 * tries the oldest message's sort key, and reports that it had to.
 */
async function history(chatId, notes) {
	const messages = new Map();
	const used = new Set();
	let cursor;
	for (let pages = 0; pages < MAX_PAGES; pages++) {
		const page = await get(
			'a chat history',
			`/v1/chats/${encodeURIComponent(chatId)}/messages`,
			cursor ? { cursor, direction: 'before' } : {}
		);
		countFields(notes.pageFields, page);
		const items = page.items ?? [];
		const had = messages.size;
		for (const message of items) messages.set(message.id, message);
		const done = (end) => ({ messages: [...messages.values()], end });
		if (!page.hasMore) return done('start reached');
		if (messages.size === had) return done('said more, nothing older came');

		let next = page.oldestCursor;
		if (!next || used.has(next)) {
			count(notes.fallbacks, next ? 'cursor repeated' : 'no cursor');
			const oldest = items.reduce((a, b) =>
				Date.parse(b.timestamp) < Date.parse(a.timestamp) ? b : a
			);
			next = oldest.sortKey;
		}
		if (!next || used.has(next)) return done('no way to go further');
		used.add(next);
		cursor = next;
	}
	return { messages: [...messages.values()], end: 'page limit' };
}

const looksLikeNumber = (text) => /^\+?[\d\s().-]{7,}$/.test(text ?? '');

/** Where could a phone number or username come from? Counts only. */
function identifiers(people) {
	const having = (test) => people.filter(test).length;
	return (
		`${people.length}; phone ${having((p) => p.phoneNumber)}, ` +
		`username ${having((p) => p.username)}, email ${having((p) => p.email)}, ` +
		`name is a number ${having((p) => looksLikeNumber(p.fullName))}, ` +
		`long number inside id ${having((p) => /\d{7,}/.test(p.id ?? ''))}`
	);
}

const others = (chat) => (chat.participants?.items ?? []).filter((p) => !p.isSelf);

async function contacts(accountId) {
	const found = [];
	const used = new Set();
	let cursor;
	for (let pages = 0; pages < 100; pages++) {
		const page = await get(
			'a contact list',
			`/v1/accounts/${encodeURIComponent(accountId)}/contacts/list`,
			{ cursor, direction: cursor ? 'before' : undefined, limit: 200 }
		);
		found.push(...(page.items ?? []));
		cursor = page.oldestCursor;
		if (!page.hasMore || !cursor || used.has(cursor)) break;
		used.add(cursor);
	}
	return found;
}

/**
 * `node scripts/beeper-trial.mjs matching`: is the long number inside a participant's id
 * their phone number? Compared where the name is a number too. Counts only.
 */
async function matching(accounts, chats) {
	for (const account of accounts) {
		const people = [...chats.values()]
			.filter((c) => c.accountID === account.accountID && c.type === 'single')
			.flatMap(others);
		const runs = (p) => String(p.id ?? '').match(/\d{7,}/g) ?? [];
		const numbered = people.filter((p) => looksLikeNumber(p.fullName) && runs(p).length);
		const same = numbered.filter((p) => {
			const end = p.fullName.replace(/\D/g, '').slice(-10);
			return runs(p).some((run) => run.endsWith(end));
		});
		const named = people.filter((p) => !looksLikeNumber(p.fullName));
		const phoneSized = named.filter((p) => runs(p).some((r) => r.length >= 10 && r.length <= 13));
		console.log(`\n== ${label(account.network ?? account.bridge?.type)}`);
		console.log(`Name is a number: id holds the same number ${same.length} of ${numbered.length}`);
		console.log(
			`Name is not a number: id holds a phone-sized number ${phoneSized.length} of ${named.length}`
		);
		try {
			const list = await contacts(account.accountID);
			const withPhone = new Set(list.filter((p) => p.phoneNumber).map((p) => p.id));
			console.log(`Contact list: ${list.length} entries, ${withPhone.size} with a phone`);
			console.log(
				`One-to-one people found in it with a phone: ` +
					`${people.filter((p) => withPhone.has(p.id)).length} of ${people.length}`
			);
		} catch (error) {
			if (!(error instanceof Stop)) throw error;
			console.log(`Contact list: ${error.message}`);
		}
	}
}

function readState() {
	try {
		return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
	} catch {
		return undefined;
	}
}

async function main() {
	const info = await get('Beeper info', '/v1/info');
	console.log(`Beeper ${label(info.app?.version)} on ${label(info.platform?.os)}`);
	if (info.server?.remote_access) {
		throw new Stop('Remote Access is on. Switch it off in Beeper, then run this again.');
	}

	token = await askToken();
	if (!token) throw new Stop('No token given.');

	const accounts = await get('the account list', '/v1/accounts');
	const before = await allChats();
	if (process.argv[2] === 'matching') return await matching(accounts, before);
	const previous = readState();
	const state = { chats: [...before.keys()].map(fingerprint), messages: {} };
	let compared = 0;
	let matched = 0;

	console.log(`\n${accounts.length} accounts, ${before.size} chats.`);
	console.log(
		`History is sampled: up to ${SAMPLE_CHATS} chats per account, ${MAX_PAGES} pages each.`
	);

	for (const [index, account] of accounts.entries()) {
		const chats = [...before.values()].filter((c) => c.accountID === account.accountID);
		const active = chats.map((c) => Date.parse(c.lastActivity ?? ''));
		const known = active.filter(Number.isFinite);

		console.log(
			`\n== ${index + 1}. ${label(account.network ?? account.bridge?.type)} ` +
				`(${label(account.bridge?.provider)}, ${label(account.status)})`
		);
		console.log(
			`Chats: ${chats.filter((c) => c.type === 'single').length} one-to-one, ` +
				`${chats.filter((c) => c.type === 'group').length} group`
		);
		console.log(
			`Last active: ${known.filter((t) => t >= MONTH_AGO).length} in 30 days, ` +
				`${known.filter((t) => t < MONTH_AGO && t >= YEAR_AGO).length} in 30 days to 12 months, ` +
				`${known.filter((t) => t < YEAR_AGO).length} older, ${active.length - known.length} unknown`
		);
		console.log(`Oldest "last active": ${day(known.reduce((a, b) => Math.min(a, b), Infinity))}`);

		const direct = chats.filter((c) => c.type === 'single');
		const people = direct.flatMap(others);
		console.log(`One-to-one contacts in the chat list: ${identifiers(people)}`);
		const participantFields = {};
		for (const p of people) countFields(participantFields, p);
		console.log(`Their fields: ${show(participantFields)}`);

		try {
			const detailed = [];
			for (const chat of sample(direct, SAMPLE_CHATS)) {
				const one = await get('one chat', `/v1/chats/${encodeURIComponent(chat.id)}`);
				detailed.push(...others(one));
			}
			console.log(`Same, opening sampled chats one by one: ${identifiers(detailed)}`);
		} catch (error) {
			if (!(error instanceof Stop)) throw error;
			console.log(`Opening single chats: ${error.message}`);
		}
		try {
			console.log(`Contact list: ${identifiers(await contacts(account.accountID))}`);
		} catch (error) {
			if (!(error instanceof Stop)) throw error;
			console.log(`Contact list: ${error.message}`);
		}

		const ends = {};
		const notes = { pageFields: {}, fallbacks: {} };
		const types = {};
		const fields = {};
		const attachmentFields = {};
		let recent = 0;
		let older = 0;
		let oldest = Infinity;
		const picked = sample(chats, SAMPLE_CHATS);

		for (const chat of picked) {
			let found;
			try {
				found = await history(chat.id, notes);
			} catch (error) {
				if (!(error instanceof Stop)) throw error;
				count(ends, 'failed');
				continue;
			}
			count(ends, found.end);
			for (const message of found.messages) {
				const at = Date.parse(message.timestamp);
				if (at >= YEAR_AGO) recent++;
				else if (at < YEAR_AGO) older++;
				if (at < oldest) oldest = at;
				count(types, label(message.type));
				countFields(fields, message);
				for (const a of message.attachments ?? []) countFields(attachmentFields, a);
			}

			const key = fingerprint(chat.id);
			const ids = new Set(found.messages.map((m) => fingerprint(m.id)));
			// The oldest ones fetched: new messages do not push these out of reach on a rerun.
			state.messages[key] = [...ids].slice(-5);
			for (const id of previous?.messages?.[key] ?? []) {
				compared++;
				if (ids.has(id)) matched++;
			}
		}

		console.log(`Sampled ${picked.length} chats: ${show(ends)}`);
		console.log(`Needed the sort key instead of a cursor: ${show(notes.fallbacks)}`);
		console.log(`History page fields: ${show(notes.pageFields)}`);
		console.log(`Messages seen: ${recent} from the last 12 months, ${older} older`);
		console.log(`Oldest message seen: ${day(oldest)}`);
		console.log(`Types: ${show(types)}`);
		console.log(`Message fields: ${show(fields)}`);
		console.log(`Attachment fields: ${show(attachmentFields)}`);
	}

	const after = await allChats();
	let fewer = 0;
	let more = 0;
	for (const [id, chat] of before) {
		const now = after.get(id)?.unreadCount;
		if (now < chat.unreadCount) fewer++;
		if (now > chat.unreadCount) more++;
	}
	console.log('\n== Checks');
	console.log(`Chats with fewer unread than at the start: ${fewer} (should be 0 if you read none)`);
	console.log(`Chats with more unread (new messages arriving): ${more}`);

	if (previous) {
		const now = new Set(state.chats);
		const kept = previous.chats.filter((id) => now.has(id)).length;
		console.log(`Chat ids from last run still there: ${kept} of ${previous.chats.length}`);
		console.log(`Message ids from last run still there: ${matched} of ${compared}`);
	} else {
		console.log('Run it once more to check that ids stay the same.');
	}
	mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
	writeFileSync(STATE_FILE, JSON.stringify(state), { mode: 0o600 });
}

main().catch((error) => {
	const reason = error instanceof Stop ? error.message : `Unexpected ${error?.name ?? 'error'}.`;
	console.error(`\nStopped: ${reason}`);
	process.exitCode = 1;
});

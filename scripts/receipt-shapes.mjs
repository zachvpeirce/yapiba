#!/usr/bin/env node
/**
 * What does Beeper say about whether a message you sent was seen? Read only. See docs/MESSAGES.md.
 *
 *   node scripts/receipt-shapes.mjs
 *
 * Only GET requests to 127.0.0.1. It asks for the token and never saves it. It prints counts of
 * the shapes of `seen` and `sendStatus`, per network: never names, numbers, message text or ids.
 * Run it yourself: no agent should have the token.
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

const BASE = `http://127.0.0.1:${Number(process.env.BEEPER_TRIAL_PORT) || 23373}`;
const CHATS_EACH = 15;
class Stop extends Error {}
let token = '';

async function get(path, query = {}) {
	const url = new URL(path, BASE);
	if (url.origin !== BASE) throw new Stop('Refused an unexpected address.');
	for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
	let response;
	try {
		response = await fetch(url, {
			method: 'GET',
			redirect: 'error',
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(60_000)
		});
		if (!response.ok) throw new Stop(`Beeper answered ${response.status}.`);
		return await response.json();
	} catch (error) {
		// Another error's message might quote what Beeper answered.
		if (error instanceof Stop) throw error;
		throw new Stop('No readable answer. Is Beeper open, with its API on?');
	}
}

function askToken() {
	const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
	const input = createInterface({
		input: process.stdin,
		output: hidden,
		terminal: !!process.stdin.isTTY
	});
	process.stdout.write('Paste the Beeper token (it stays hidden), then press Return: ');
	return new Promise((resolve) => {
		input.once('line', (line) => {
			resolve(line.trim());
			input.close();
		});
		input.once('close', () => resolve(''));
	}).finally(() => process.stdout.write('\n'));
}

const kind = (value) =>
	typeof value === 'boolean'
		? String(value)
		: typeof value === 'string'
			? 'a time or word'
			: typeof value;

async function main() {
	token = await askToken();
	if (!token) throw new Stop('No token given.');
	const networks = new Map(
		(await get('/v1/accounts')).map((a) => [a.accountID, String(a.network ?? a.accountID)])
	);
	const done = new Map();
	const tally = new Map();
	for (const chat of (await get('/v1/chats', { limit: '200' })).items ?? []) {
		const network = networks.get(chat.accountID);
		if (!network || chat.type !== 'single' || (done.get(network) ?? 0) >= CHATS_EACH) continue;
		done.set(network, (done.get(network) ?? 0) + 1);
		const people = chat.participants?.items ?? [];
		const who = (id) => {
			const found = people.find((p) => p.id === id);
			return found ? (found.isSelf ? 'you' : 'them') : 'an id not in the chat';
		};
		const page = await get(`/v1/chats/${encodeURIComponent(chat.id)}/messages`);
		for (const m of page.items ?? []) {
			if (!m.isSender) continue;
			let seen = 'seen: not there';
			if (m.seen && typeof m.seen === 'object') {
				const parts = Object.entries(m.seen).map(([id, v]) => `${who(id)}=${kind(v)}`);
				seen = `seen: table (${parts.sort().join(', ') || 'empty'})`;
			} else if (m.seen !== undefined) seen = `seen: ${kind(m.seen)}`;
			const status = m.sendStatus;
			const to = [...new Set((status?.deliveredToUsers ?? []).map(who))].sort().join(', ');
			const sent = status
				? `status: ${String(status.status).slice(0, 20)}, delivered to: ${to || 'nobody listed'}`
				: 'no status';
			const line = `${network} | ${seen} | ${sent}`;
			tally.set(line, (tally.get(line) ?? 0) + 1);
		}
	}
	console.log('\nYour sent messages in recent one-to-one chats, by what Beeper says of them:\n');
	for (const [line, n] of [...tally].sort()) console.log(`${String(n).padStart(5)}  ${line}`);
}

main().catch((error) => {
	console.error(error instanceof Stop ? error.message : `Stopped: ${error.name}`);
	process.exitCode = 1;
});

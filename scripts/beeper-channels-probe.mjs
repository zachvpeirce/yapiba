#!/usr/bin/env node
/**
 * Read-only question for the Beeper running on this computer: can it list its bridges and the
 * ways to connect each one, and what state is each account in? See docs/MESSAGES.md.
 *
 *   node scripts/beeper-channels-probe.mjs
 *
 * It only makes GET requests to 127.0.0.1, asks for the token and never saves it. It prints
 * network names, states and counts. It never prints names, numbers, ids or message text, and it
 * never starts a login or changes anything. Use the same read-only token the app uses.
 * Run it yourself: no agent should have the token.
 */
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

// Only the port can be changed (for testing). The host and method cannot.
const BASE = `http://127.0.0.1:${Number(process.env.BEEPER_TRIAL_PORT) || 23373}`;

let token = '';

class Stop extends Error {}

/** Beeper's own labels only. Anything unexpected is not echoed. */
const label = (text) => (/^[A-Za-z0-9 _.\-/()]{1,40}$/.test(text ?? '') ? text : 'other');
const count = (tally, key) => (tally[key] = (tally[key] ?? 0) + 1);
const show = (tally) =>
	Object.entries(tally)
		.sort((a, b) => b[1] - a[1])
		.map(([key, n]) => `${key} ${n}`)
		.join(', ') || 'none';

/** Never throws for an answer Beeper gives: whether the address exists is the point. */
async function get(what, path) {
	const url = new URL(path, BASE);
	if (url.origin !== BASE) throw new Stop(`Refused an unexpected address for ${what}.`);
	let response;
	try {
		response = await fetch(url, {
			method: 'GET',
			redirect: 'error',
			headers: { Authorization: `Bearer ${token}` },
			signal: AbortSignal.timeout(30_000)
		});
	} catch {
		throw new Stop(`No answer for ${what}. Is Beeper open, with its API switched on?`);
	}
	const version = response.headers.get('x-beeper-desktop-version') ?? undefined;
	if (!response.ok) return { status: response.status, version };
	try {
		return { status: response.status, version, body: await response.json() };
	} catch {
		return { status: response.status, version, unreadable: true };
	}
}

function askToken() {
	const hidden = new Writable({ write: (_chunk, _encoding, done) => done() });
	const terminal = !!process.stdin.isTTY;
	const input = createInterface({ input: process.stdin, output: hidden, terminal });
	process.stdout.write('Paste the Beeper token (it stays hidden), then press Return: ');
	return new Promise((resolve) => {
		input.once('line', (line) => {
			resolve(line.trim());
			input.close();
		});
		input.once('close', () => resolve(''));
	}).finally(() => process.stdout.write('\n'));
}

const verdict = (answer) =>
	answer.status === 200
		? answer.unreadable
			? 'answered, but not readable'
			: 'works'
		: answer.status === 404
			? 'not there (this Beeper is too old, or does not offer it)'
			: answer.status === 401 || answer.status === 403
				? `refused (${answer.status}): this token may not use it`
				: `answered ${answer.status}`;

async function main() {
	token = await askToken();
	if (!token) throw new Stop('No token was given.');

	const info = await get('the app info', '/v1/info');
	if (info.status === 401) throw new Stop('Beeper did not accept the token. It may have expired.');
	console.log(`Beeper version: ${label(info.version)}`);

	const accounts = await get('the account list', '/v1/accounts');
	console.log(`\n/v1/accounts: ${verdict(accounts)}`);
	const list = Array.isArray(accounts.body) ? accounts.body : (accounts.body?.items ?? []);
	for (const a of list) {
		const bridge = a.bridge ?? {};
		console.log(
			`  ${label(a.network)}: status ${label(a.status)}, runs ${label(bridge.provider)}, ` +
				`bridge ${label(bridge.type)}, has a login id ${a.loginID ? 'yes' : 'no'}`
		);
	}

	const bridges = await get('the bridge list', '/v1/bridges');
	console.log(`\n/v1/bridges: ${verdict(bridges)}`);
	const items = bridges.body?.items ?? [];
	const stepTally = {};
	for (const b of items) {
		const flows = await get(
			'the login flows',
			`/v1/bridges/${encodeURIComponent(b.id)}/login-flows`
		);
		const names = (flows.body?.items ?? []).map((f) => label(f.name ?? f.id));
		for (const name of names) count(stepTally, name);
		console.log(
			`  ${label(b.displayName ?? b.type)}: ${label(b.status)}, runs ${label(b.provider)}, ` +
				`${b.activeAccountCount ?? 0} connected, several accounts ` +
				`${b.supportsMultipleAccounts ? 'allowed' : 'not allowed'}; ` +
				`connect ways: ${flows.status === 200 ? names.join(' | ') || 'none listed' : verdict(flows)}`
		);
	}
	if (items.length) console.log(`\nConnect ways in all: ${show(stepTally)}`);

	console.log(
		'\nNothing was started or changed. Paste this output to the agent: it holds no names, ' +
			'numbers or ids.'
	);
}

main().catch((error) => {
	// Only our own words: another error might quote what Beeper said.
	console.error(error instanceof Stop ? error.message : 'The probe stopped unexpectedly.');
	process.exitCode = 1;
});

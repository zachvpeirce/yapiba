/**
 * The Matrix server Yapiba uses: the one connected in Settings, else the one the environment
 * names. A connection typed in Settings is encrypted, address and token together.
 *
 * One Matrix token both reads and sends, so sending stays off until the owner switches it on,
 * however the server was named. The environment's needs `YAP_ALLOW_SEND=1` as well.
 *
 * The token must never appear in logs, errors, API responses or the UI.
 */
import { eq, sql } from 'drizzle-orm';
import { BackendError } from '../backend/index.ts';
import { parseAddress, reach } from '../beeper/address.ts';
import type { Db } from '../db/index.ts';
import { matrixConnection as table } from '../db/schema.ts';
import { open, seal } from '../keys.ts';
import { matrixApi } from './api.ts';
import { liveHere, matrixBridges, matrixConfig, type Bridge, type MatrixConfig } from './config.ts';
import { signIn } from './provision.ts';

type Env = Record<string, string | undefined>;

/** What is sealed for a server typed in Settings. Bridges are optional. */
type Saved = { url: string; token: string; bridges?: Bridge[]; secret?: string };

export type MatrixConnection = {
	config: MatrixConfig;
	via: 'db' | 'env';
	/** Where the bridges' addresses and secret came from. */
	bridgesVia: 'db' | 'env' | 'none';
	sendOn: boolean;
};

const row = async (db: Db, ownerId: string) =>
	(await db.select().from(table).where(eq(table.ownerId, ownerId)))[0];

/** The environment's needs its own permission as well as the switch. */
export const mayToggle = (via: 'db' | 'env', env: Env = process.env) =>
	via === 'db' || env.YAP_ALLOW_SEND === '1';

/** A copied database carries the stored token, and must not use it from somewhere else. */
function mustBeLive(env: Env) {
	if (liveHere(env)) return;
	throw new BackendError(
		'This copy is not at YAP_ORIGIN, so it leaves the Matrix server saved in Settings alone. Set YAP_LIVE=1 to use it anyway.',
		true
	);
}

export async function matrixConnected(db: Db, ownerId: string, env: Env = process.env) {
	if (env.YAP_SAMPLE) return false;
	return !!(await row(db, ownerId))?.sealed || !!matrixConfig(env);
}

export async function matrixConnection(
	db: Db,
	ownerId: string,
	env: Env = process.env
): Promise<MatrixConnection | undefined> {
	if (env.YAP_SAMPLE) return undefined;
	const stored = await row(db, ownerId);
	let config: MatrixConfig | undefined;
	let typed = false;
	if (stored?.sealed) {
		mustBeLive(env);
		const saved = unseal(stored.sealed, env);
		// A name may have moved since it was typed, and plain http carries the token in the open.
		if (!(await allowed(saved.url))) {
			throw new BackendError('Your Matrix server is no longer on a private network.', true);
		}
		// Screen's or environment's, never mixed: a secret only goes to the addresses given with it.
		const bridges: Bridge[] = [];
		for (const bridge of saved.bridges ?? []) {
			if (await allowed(bridge.url)) bridges.push(bridge);
		}
		typed = !!saved.secret && bridges.length > 0;
		config = {
			url: saved.url,
			token: saved.token,
			...(typed ? { bridges, secret: saved.secret } : matrixBridges(env))
		};
	} else {
		config = matrixConfig(env);
	}
	if (!config) return undefined;
	const via = stored?.sealed ? 'db' : 'env';
	const bridgesVia = typed ? 'db' : config.secret && config.bridges.length ? 'env' : 'none';
	return {
		config,
		via,
		bridgesVia,
		sendOn: stored?.sendFor === config.url && mayToggle(via, env)
	};
}

function unseal(sealed: string, env: Env): Saved {
	try {
		return JSON.parse(open('matrix-token', sealed, env));
	} catch {
		throw new BackendError(
			'Yapiba could not unlock the stored Matrix token. Connect your server again.',
			true,
			'token'
		);
	}
}

/** https anywhere; plain http only to this computer or a private network. */
const allowed = async (url: string) =>
	url.startsWith('https:') || (await reach(url, {})) !== 'refused';

/** Asks the server there who the token belongs to. Errors are safe to show. */
export async function tryMatrix(typed: string, token: string) {
	const url = parseAddress(typed.includes('://') ? typed : `https://${typed}`);
	if (!url) {
		throw new BackendError(
			'Use an address like https://matrix.example.com, with nothing after it.'
		);
	}
	if (!(await allowed(url))) {
		throw new BackendError(
			'Plain http is only for this computer or a private network. Use https for that address.'
		);
	}
	// A header cannot hold other characters, and the failure would read as the server being away.
	if (!/^[\x21-\x7e]+$/.test(token)) throw new BackendError('That does not look like a token.');
	const found = await matrixApi({ url, token, bridges: [] }).get<{ user_id?: unknown }>(
		'/v3/account/whoami'
	);
	if (typeof found?.user_id !== 'string') {
		throw new BackendError('That address did not answer as a Matrix server does.');
	}
	return { url, userId: found.user_id };
}

async function save(db: Db, ownerId: string, values: Partial<typeof table.$inferInsert>) {
	await db
		.insert(table)
		.values({ ownerId, ...values })
		.onConflictDoUpdate({ target: table.ownerId, set: { ...values, updatedAt: sql`now()` } });
}

/** Stores the connection after trying it. Sending is off again for another server or account. */
export async function connectMatrix(
	db: Db,
	ownerId: string,
	typed: string,
	token: string,
	env: Env = process.env
) {
	mustBeLive(env);
	const { url, userId } = await tryMatrix(typed, token);
	// A new token for the same server keeps its bridges.
	let kept: Pick<Saved, 'bridges' | 'secret'> = {};
	try {
		const had = (await row(db, ownerId))?.sealed;
		const saved = had ? unseal(had, env) : undefined;
		if (saved?.url === url) kept = { bridges: saved.bridges, secret: saved.secret };
	} catch {
		// Unreadable: there is nothing to keep.
	}
	const sealed = seal('matrix-token', JSON.stringify({ url, token, ...kept }), env);
	await save(db, ownerId, { sealed, sendFor: null });
	return { url, userId };
}

/** `name=address` lines, one for each bridge. Errors are safe to show. */
async function readBridges(typed: string): Promise<Bridge[]> {
	const bridges: Bridge[] = [];
	for (const line of typed.split(/[\n,]/)) {
		if (!line.trim()) continue;
		const found = /^\s*([a-z0-9_-]{1,32})\s*=\s*(\S+)\s*$/i.exec(line);
		const url = found && parseAddress(found[2]);
		if (!found || !url) {
			throw new BackendError('Write each bridge as name=address, like whatsapp=http://host:29318.');
		}
		if (!(await allowed(url))) {
			throw new BackendError('Plain http is only for this computer or a private network.');
		}
		bridges.push({ network: found[1].toLowerCase(), url });
	}
	if (!bridges.length || bridges.length > 20) throw new BackendError('Add at least one bridge.');
	return bridges;
}

/**
 * Stores where the bridges are, with their shared secret, beside a server typed in Settings.
 * Each has to answer to it first.
 */
export async function saveBridges(
	db: Db,
	ownerId: string,
	typed: string,
	secret: string,
	env: Env = process.env
) {
	const sealed = (await row(db, ownerId))?.sealed;
	if (!sealed) throw new BackendError('Connect your Matrix server here first.');
	mustBeLive(env);
	const saved = unseal(sealed, env);
	const bridges = await readBridges(typed);
	if (!/^[\x21-\x7e]{16,}$/.test(secret)) {
		throw new BackendError('A provisioning secret has at least 16 characters and no spaces.');
	}
	const answered = await signIn({ url: saved.url, token: saved.token, bridges, secret }).status();
	const silent = answered.filter((bridge) => !bridge.reachable).map((bridge) => bridge.network);
	if (silent.length) {
		throw new BackendError(
			`No answer from ${silent.join(', ')}. Check the address and the secret.`
		);
	}
	const next = JSON.stringify({ ...saved, bridges, secret });
	await save(db, ownerId, { sealed: seal('matrix-token', next, env) });
}

export async function removeBridges(db: Db, ownerId: string, env: Env = process.env) {
	const sealed = (await row(db, ownerId))?.sealed;
	if (!sealed) return;
	const { url, token } = unseal(sealed, env);
	await save(db, ownerId, { sealed: seal('matrix-token', JSON.stringify({ url, token }), env) });
}

export async function disconnectMatrix(db: Db, ownerId: string) {
	await save(db, ownerId, { sealed: null, sendFor: null });
}

/** False when there is nothing to switch, or the environment does not permit it. */
export async function setMatrixSending(
	db: Db,
	ownerId: string,
	on: boolean,
	env: Env = process.env
): Promise<boolean> {
	if (!on) {
		await save(db, ownerId, { sendFor: null });
		return true;
	}
	const found = await matrixConnection(db, ownerId, env);
	if (!found || !mayToggle(found.via, env)) return false;
	await save(db, ownerId, { sendFor: found.config.url });
	return true;
}

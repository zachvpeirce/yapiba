/**
 * Encrypted Beeper access token storage and token-resolution precedence.
 *
 * Precedence:
 * 1. In practice mode (`YAP_SAMPLE=1`), Beeper is always off.
 * 2. If the database holds a `beeper_connection` row for the owner, its encrypted token wins
 *    for both reading and sending. Sending with the DB token is gated by `send_enabled` (off
 *    by default, toggled explicitly in Settings).
 * 3. Otherwise, the legacy `BEEPER_TOKEN` / `BEEPER_TOKEN_FILE` and
 *    `BEEPER_SEND_TOKEN` / `BEEPER_SEND_TOKEN_FILE` (+ `YAP_ALLOW_SEND=1`) settings work
 *    unchanged.
 *
 * A connection made with an address keeps it with the token. Otherwise Beeper is at
 * `BEEPER_URL`, or on this computer.
 *
 * The token must never appear in logs, errors, API responses or the UI.
 */
import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { beeperConnection, type StoredBeeperAccount } from '../db/schema.ts';
import { needsReseal, open as openWith, seal as sealWith } from '../keys.ts';
import { sendAllowed } from '../live.ts';
import { addressAt, parseAddress } from './address.ts';
import { BeeperError } from './api.ts';

type Env = Record<string, string | undefined>;

export const sealBeeperToken = (token: string, env: Env = process.env): string =>
	sealWith('beeper-token', token, env);

export const openBeeperToken = (sealed: string, env: Env = process.env): string =>
	openWith('beeper-token', sealed, env);

/**
 * Port for Beeper on loopback. Explicit `BEEPER_PORT` always wins; otherwise headless setup and
 * DB-backed tokens default to 23374 (Beeper Server) while legacy env tokens keep 23373.
 */
export function beeperPort(source: 'db' | 'env' | 'setup', env: Env = process.env): number {
	const explicit = Number(env.BEEPER_PORT);
	if (Number.isInteger(explicit) && explicit > 0 && explicit <= 65535) return explicit;
	return source === 'env' ? 23373 : 23374;
}

/**
 * Where Beeper is when a connection names no address of its own: `BEEPER_URL`, else this
 * computer.
 */
export function beeperAddress(source: 'db' | 'env' | 'setup', env: Env = process.env): string {
	if (!env.BEEPER_URL) return addressAt(beeperPort(source, env));
	const address = parseAddress(env.BEEPER_URL);
	if (!address) throw new BeeperError('BEEPER_URL is not an http or https address.', true);
	return address;
}

export type ResolvedBeeperToken = {
	token: string;
	source: 'db' | 'env';
	port: number;
	address: string;
	/** The address was typed in Settings and stored with the token: the token goes nowhere else. */
	own: boolean;
	sendEnabled: boolean;
};

/** An address typed in Settings is sealed with the token, so they are never apart. */
function unpack(plain: string): { token: string; address?: string } {
	return plain.startsWith('{') ? JSON.parse(plain) : { token: plain };
}

function stored(plain: string, env: Env) {
	const { token, address } = unpack(plain);
	return {
		token,
		port: beeperPort('db', env),
		address: address ?? beeperAddress('db', env),
		own: !!address
	};
}

const UNREADABLE_TOKEN =
	'Yapiba could not unlock the stored Beeper token. Check YAP_ENCRYPTION_KEY or connect Beeper again.';

async function decryptRow(db: Db, ownerId: string, sealed: string, env: Env): Promise<string> {
	let plain: string;
	try {
		plain = openBeeperToken(sealed, env);
	} catch {
		throw new BeeperError(UNREADABLE_TOKEN, true, 'token');
	}
	if (needsReseal(sealed, env)) {
		await db
			.update(beeperConnection)
			.set({ accessToken: sealBeeperToken(plain, env), updatedAt: sql`now()` })
			.where(eq(beeperConnection.ownerId, ownerId));
	}
	return plain;
}

/**
 * Saves (or replaces) the encrypted Beeper access token for the owner. Sending defaults to off,
 * and is turned off again when the address changes: it was switched on for another Beeper.
 */
export async function saveBeeperToken(
	db: Db,
	ownerId: string,
	token: string,
	env: Env = process.env,
	address?: string
): Promise<void> {
	const trimmed = token.trim();
	if (!trimmed || trimmed.startsWith('{')) {
		throw new BeeperError('Beeper did not return an access token.', true, 'token');
	}
	const sealed = sealBeeperToken(
		address ? JSON.stringify({ token: trimmed, address }) : trimmed,
		env
	);
	const [had] = await db
		.select({ accessToken: beeperConnection.accessToken })
		.from(beeperConnection)
		.where(eq(beeperConnection.ownerId, ownerId));
	let moved = !!address;
	try {
		if (had) moved = unpack(openBeeperToken(had.accessToken, env)).address !== address;
	} catch {
		// An unreadable one says nothing about where it was.
		moved = true;
	}
	await db
		.insert(beeperConnection)
		.values({ ownerId, accessToken: sealed, sendEnabled: false })
		.onConflictDoUpdate({
			target: beeperConnection.ownerId,
			set: {
				accessToken: sealed,
				...(moved && { sendEnabled: false }),
				updatedAt: sql`now()`
			}
		});
}

/** Toggles sending for a DB-stored Beeper connection. Returns false if none is stored. */
export async function setBeeperSendEnabled(
	db: Db,
	ownerId: string,
	enabled: boolean
): Promise<boolean> {
	const rows = await db
		.update(beeperConnection)
		.set({ sendEnabled: enabled, updatedAt: sql`now()` })
		.where(eq(beeperConnection.ownerId, ownerId))
		.returning({ ownerId: beeperConnection.ownerId });
	return rows.length > 0;
}

/** Updates the cached sanitised accounts list on a DB connection row (if one exists). */
export async function saveBeeperAccounts(
	db: Db,
	ownerId: string,
	accounts: StoredBeeperAccount[]
): Promise<void> {
	await db
		.update(beeperConnection)
		.set({ accounts, updatedAt: sql`now()` })
		.where(eq(beeperConnection.ownerId, ownerId));
}

/** Removes the stored DB Beeper connection (e.g. Disconnect). */
export async function clearBeeperToken(db: Db, ownerId: string): Promise<void> {
	await db.delete(beeperConnection).where(eq(beeperConnection.ownerId, ownerId));
}

/** Resolves the token for reading from Beeper. DB token wins over env var if present. */
export async function resolveReadToken(
	db: Db,
	ownerId: string,
	env: Env = process.env
): Promise<ResolvedBeeperToken | undefined> {
	if (env.YAP_SAMPLE) return undefined;
	const [row] = await db
		.select()
		.from(beeperConnection)
		.where(eq(beeperConnection.ownerId, ownerId));
	if (row) {
		const plain = await decryptRow(db, ownerId, row.accessToken, env);
		return { ...stored(plain, env), source: 'db', sendEnabled: row.sendEnabled };
	}
	if (env.BEEPER_TOKEN) {
		return {
			token: env.BEEPER_TOKEN,
			source: 'env',
			port: beeperPort('env', env),
			address: beeperAddress('env', env),
			own: false,
			sendEnabled: sendAllowed(env)
		};
	}
	return undefined;
}

/** Resolves the token for sending via Beeper. DB token wins (gated by `sendEnabled`); else env. */
export async function resolveSendToken(
	db: Db,
	ownerId: string,
	env: Env = process.env
): Promise<Omit<ResolvedBeeperToken, 'sendEnabled'> | undefined> {
	if (env.YAP_SAMPLE) return undefined;
	const [row] = await db
		.select()
		.from(beeperConnection)
		.where(eq(beeperConnection.ownerId, ownerId));
	if (row) {
		if (!row.sendEnabled) return undefined;
		const plain = await decryptRow(db, ownerId, row.accessToken, env);
		return { ...stored(plain, env), source: 'db' };
	}
	if (sendAllowed(env)) {
		return {
			token: env.BEEPER_SEND_TOKEN!,
			source: 'env',
			port: beeperPort('env', env),
			address: beeperAddress('env', env),
			own: false
		};
	}
	return undefined;
}

/** Non-sensitive summary of how Yapiba is currently configured to talk to Beeper. */
export async function beeperTokenStatus(
	db: Db,
	ownerId: string,
	env: Env = process.env
): Promise<{
	source: 'db' | 'env' | 'none';
	sendEnabled: boolean;
	canToggleSend: boolean;
}> {
	if (env.YAP_SAMPLE) return { source: 'none', sendEnabled: false, canToggleSend: false };
	const [row] = await db
		.select({ sendEnabled: beeperConnection.sendEnabled })
		.from(beeperConnection)
		.where(eq(beeperConnection.ownerId, ownerId));
	if (row) {
		return { source: 'db', sendEnabled: row.sendEnabled, canToggleSend: true };
	}
	if (env.BEEPER_TOKEN) {
		return { source: 'env', sendEnabled: sendAllowed(env), canToggleSend: false };
	}
	return { source: 'none', sendEnabled: false, canToggleSend: false };
}

/** Where the stored connection's Beeper is, if there is one (for `/readyz`). */
export async function dbBeeperAddress(db: Db, env: Env = process.env): Promise<string | undefined> {
	const [row] = await db.select().from(beeperConnection).limit(1);
	if (!row) return undefined;
	try {
		return stored(openBeeperToken(row.accessToken, env), env).address;
	} catch {
		return beeperAddress('db', env);
	}
}

/** Signing in to Google, keeping that sign-in, and running the sync in the background. */
import { eq } from 'drizzle-orm';
import { createHash, randomBytes } from 'node:crypto';
import * as carddav from '../carddav/connection.ts';
import { needsReseal, open as openWith, seal as sealWith } from '../keys.ts';
import type { Db } from '../db/index.ts';
import { googleConnection } from '../db/schema.ts';
import { googleApi } from './api.ts';
import { runSync } from './sync.ts';

export const SCOPE = 'https://www.googleapis.com/auth/contacts';
const EVERY = 5 * 60_000;
const AFTER_EDIT = 10_000;

/** A pretend Google for trying the screens. Only a development server listens to this. */
function addresses(dev: boolean) {
	const standIn = dev ? process.env.GOOGLE_STANDIN_URL : undefined;
	return {
		auth: standIn ? `${standIn}/auth` : 'https://accounts.google.com/o/oauth2/v2/auth',
		token: standIn ? `${standIn}/token` : 'https://oauth2.googleapis.com/token',
		api: standIn ?? 'https://people.googleapis.com'
	};
}

/** Made-up practice people must never reach a real address book. */
export const isConfigured = () =>
	!!process.env.GOOGLE_CLIENT_ID && !!process.env.GOOGLE_CLIENT_SECRET && !process.env.YAP_SAMPLE;

// The sign-in is stored encrypted, with a key of its own (`keys.ts`).
export const seal = (text: string): string => sealWith('google-token', text);
export const open = (sealed: string): string => openWith('google-token', sealed);

export function startSignIn(dev: boolean, redirectUri: string) {
	const state = randomBytes(16).toString('base64url');
	const verifier = randomBytes(32).toString('base64url');
	const query = new URLSearchParams({
		client_id: process.env.GOOGLE_CLIENT_ID!,
		redirect_uri: redirectUri,
		response_type: 'code',
		scope: SCOPE,
		// Both are needed to be given a refresh token that works while you are away.
		access_type: 'offline',
		prompt: 'consent',
		state,
		code_challenge: createHash('sha256').update(verifier).digest('base64url'),
		code_challenge_method: 'S256'
	});
	return { url: `${addresses(dev).auth}?${query}`, state, verifier };
}

type Tokens = { access_token?: string; refresh_token?: string; scope?: string; error?: string };

async function token(dev: boolean, body: Record<string, string>): Promise<Tokens> {
	const response = await fetch(addresses(dev).token, {
		method: 'POST',
		body: new URLSearchParams({
			client_id: process.env.GOOGLE_CLIENT_ID!,
			client_secret: process.env.GOOGLE_CLIENT_SECRET!,
			...body
		}),
		signal: AbortSignal.timeout(30_000)
	});
	const tokens: Tokens = await response.json().catch(() => ({}));
	if (tokens.error === 'invalid_grant') {
		throw new Error('The Google sign-in has ended. Disconnect, then connect again.');
	}
	if (!response.ok) throw new Error('Google did not accept the sign-in.');
	return tokens;
}

export async function finishSignIn(
	db: Db,
	dev: boolean,
	ownerId: string,
	{ code, verifier, redirectUri }: { code: string; verifier: string; redirectUri: string }
) {
	const tokens = await token(dev, {
		grant_type: 'authorization_code',
		code,
		code_verifier: verifier,
		redirect_uri: redirectUri
	});
	if (!tokens.refresh_token || !tokens.scope?.split(' ').includes(SCOPE)) {
		throw new Error('Access to contacts was not given.');
	}
	// A new sign-in starts with a preview again, and a full read.
	const fresh = {
		refreshToken: seal(tokens.refresh_token),
		enabled: false,
		syncToken: null,
		report: null,
		lastError: null
	};
	await db
		.insert(googleConnection)
		.values({ ownerId, ...fresh })
		.onConflictDoUpdate({ target: googleConnection.ownerId, set: fresh });
}

export async function connectionOf(db: Db, ownerId: string) {
	const [found] = await db
		.select()
		.from(googleConnection)
		.where(eq(googleConnection.ownerId, ownerId));
	return found;
}

export const UNREADABLE =
	'The Google sign-in can no longer be read. Connect Google again, or put the old key in YAP_ENCRYPTION_KEY_PREVIOUS.';

/** The refresh token, sealed again with the newest key when it was sealed the old way or with an older secret. */
export async function readRefreshToken(db: Db, ownerId: string, sealed: string): Promise<string> {
	let plain: string;
	try {
		plain = open(sealed);
	} catch {
		throw new Error(UNREADABLE);
	}
	if (needsReseal(sealed)) {
		await db
			.update(googleConnection)
			.set({ refreshToken: seal(plain) })
			.where(eq(googleConnection.ownerId, ownerId));
	}
	return plain;
}

export async function run(db: Db, dev: boolean, ownerId: string, options = {}) {
	const connection = await connectionOf(db, ownerId);
	if (!connection || !isConfigured()) return;
	let refreshToken: string;
	try {
		refreshToken = await readRefreshToken(db, ownerId, connection.refreshToken);
	} catch (error) {
		// The Google screen shows this, as it does any other reason the sync stopped.
		const message = error instanceof Error ? error.message : UNREADABLE;
		await db
			.update(googleConnection)
			.set({ lastError: message, lastRunAt: new Date() })
			.where(eq(googleConnection.ownerId, ownerId));
		throw error;
	}
	let access: Promise<string> | undefined;
	const accessToken = () =>
		(access ??= token(dev, {
			grant_type: 'refresh_token',
			refresh_token: refreshToken
		}).then((t) => t.access_token!));
	return runSync(db, ownerId, googleApi(accessToken, addresses(dev).api), options);
}

/** Run for a screen button: the failure is already saved for the screen to show. */
export async function tryRun(db: Db, dev: boolean, ownerId: string, options = {}) {
	await run(db, dev, ownerId, options).catch((error) => {
		console.error('Google sync stopped:', error instanceof Error ? error.message : error);
	});
}

// Kept on globalThis so a dev-server reload does not start a second timer.
const held = globalThis as {
	yapGoogleTimer?: ReturnType<typeof setInterval>;
	yapGoogleSoon?: Map<string, ReturnType<typeof setTimeout>>;
};

/** Starts every address book's timer, Google's and CardDAV's. */
export function startTimer(db: () => Promise<Db>, dev: boolean) {
	carddav.startTimer(db);
	clearInterval(held.yapGoogleTimer);
	if (!isConfigured()) return;
	held.yapGoogleTimer = setInterval(async () => {
		try {
			const on = await (
				await db()
			)
				.select({ ownerId: googleConnection.ownerId })
				.from(googleConnection)
				.where(eq(googleConnection.enabled, true));
			for (const { ownerId } of on) await tryRun(await db(), dev, ownerId);
		} catch (error) {
			console.error('Google sync timer:', error instanceof Error ? error.message : error);
		}
	}, EVERY).unref();
}

/** Shortly after an edit, once typing has settled. */
export function syncSoon(db: Db, dev: boolean, ownerId: string) {
	carddav.syncSoon(db, ownerId);
	if (!isConfigured()) return;
	const waiting = (held.yapGoogleSoon ??= new Map());
	clearTimeout(waiting.get(ownerId));
	waiting.set(ownerId, setTimeout(() => tryRun(db, dev, ownerId), AFTER_EDIT).unref());
}

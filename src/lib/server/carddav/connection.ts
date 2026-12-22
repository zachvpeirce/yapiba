/** Keeping the sign-in to a CardDAV server, and running the sync in the background. */
import { and, eq, like, not } from 'drizzle-orm';
import { open, seal } from '../keys.ts';
import { linksOf } from '../contacts-host.ts';
import type { Db } from '../db/index.ts';
import { carddavConnection, carddavContact, contactSyncLink } from '../db/schema.ts';
import { cardDav, type Login } from './client.ts';
import { runSync } from './sync.ts';

const EVERY = 5 * 60_000;
const AFTER_EDIT = 10_000;

/** Made-up practice people must never reach a real address book. */
export const isAvailable = () => !process.env.YAP_SAMPLE;

export class CardDavSetupError extends Error {}

/** Addresses that do not leave this computer or this network. */
function isLocal(host: string) {
	// An IPv6 literal has no dots, so it is judged by its range: loopback, unique local
	// (fc00::/7) or link local (fe80::/10).
	if (host.startsWith('[')) return /^\[(::1\]|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/.test(host);
	return (
		host === 'localhost' ||
		!host.includes('.') ||
		/\.(local|internal|lan|home\.arpa|ts\.net)$/.test(host) ||
		/^(127|10)\.\d+\.\d+\.\d+$/.test(host) ||
		/^192\.168\.\d+\.\d+$/.test(host) ||
		/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host) ||
		/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(host)
	);
}

/** The address as typed, with `https` assumed. A password goes unencrypted only nearby. */
export function cleanUrl(typed: string): string {
	const text = typed.trim();
	let url: URL;
	try {
		url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
	} catch {
		throw new CardDavSetupError('That is not a web address.');
	}
	if (url.username || url.password) {
		throw new CardDavSetupError('Put the user name and password in their own boxes.');
	}
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal(url.hostname))) {
		throw new CardDavSetupError('Use an https address, so your password is not sent in the open.');
	}
	return url.href;
}

export async function connectionOf(db: Db, ownerId: string) {
	const [found] = await db
		.select()
		.from(carddavConnection)
		.where(eq(carddavConnection.ownerId, ownerId));
	return found;
}

/**
 * Signs in once to check, then keeps the sign-in. It starts with a preview. Pairings with cards
 * of another address book are forgotten; the people stay.
 */
export async function connect(db: Db, ownerId: string, login: Login) {
	const url = cleanUrl(login.url);
	const books = await cardDav({ ...login, url }).books();
	const bookUrl = books[0].url;
	const inBook = `${bookUrl.replace(/[\\%_]/g, '\\$&')}%`;
	await db
		.delete(carddavContact)
		.where(and(eq(carddavContact.ownerId, ownerId), not(like(carddavContact.href, inBook))));
	await db
		.delete(contactSyncLink)
		.where(
			and(
				eq(contactSyncLink.ownerId, ownerId),
				eq(contactSyncLink.provider, 'carddav'),
				not(like(contactSyncLink.externalId, inBook))
			)
		);
	const fresh = {
		url,
		bookUrl,
		username: login.username,
		password: seal('carddav-password', login.password),
		enabled: false,
		decisions: {},
		report: null,
		lastError: null
	};
	await db
		.insert(carddavConnection)
		.values({ ownerId, ...fresh })
		.onConflictDoUpdate({ target: carddavConnection.ownerId, set: fresh });
}

/** Answers "Same person?" for one person. */
export async function answer(db: Db, ownerId: string, personId: string, choice: string) {
	const found = await connectionOf(db, ownerId);
	if (!found) return;
	const linked = (await linksOf(db, ownerId, 'carddav')).some((l) => l.externalId === choice);
	if (linked) return;
	await db
		.update(carddavConnection)
		.set({ decisions: { ...found.decisions, [personId]: choice } })
		.where(eq(carddavConnection.ownerId, ownerId));
}

export async function run(db: Db, ownerId: string, options = {}) {
	const connection = await connectionOf(db, ownerId);
	if (!connection || !isAvailable()) return;
	let password: string;
	try {
		password = open('carddav-password', connection.password);
	} catch {
		const message =
			'The address book password can no longer be read. Connect again, or put the old key in YAP_ENCRYPTION_KEY_PREVIOUS.';
		await db
			.update(carddavConnection)
			.set({ lastError: message, lastRunAt: new Date() })
			.where(eq(carddavConnection.ownerId, ownerId));
		throw new Error(message);
	}
	const { url, username } = connection;
	return runSync(db, ownerId, cardDav({ url, username, password }), options);
}

/** Run for a screen button or a timer: the failure is already saved for the screen to show. */
export async function tryRun(db: Db, ownerId: string, options = {}) {
	await run(db, ownerId, options).catch((error) => {
		console.error('CardDAV sync stopped:', error instanceof Error ? error.message : error);
	});
}

// Kept on globalThis so a dev-server reload does not start a second timer.
const held = globalThis as {
	yapCardDavTimer?: ReturnType<typeof setInterval>;
	yapCardDavSoon?: Map<string, ReturnType<typeof setTimeout>>;
};

export function startTimer(db: () => Promise<Db>) {
	clearInterval(held.yapCardDavTimer);
	if (!isAvailable()) return;
	held.yapCardDavTimer = setInterval(async () => {
		try {
			const on = await (
				await db()
			)
				.select({ ownerId: carddavConnection.ownerId })
				.from(carddavConnection)
				.where(eq(carddavConnection.enabled, true));
			for (const { ownerId } of on) await tryRun(await db(), ownerId);
		} catch (error) {
			console.error('CardDAV sync timer:', error instanceof Error ? error.message : error);
		}
	}, EVERY).unref();
}

/** Shortly after an edit, once typing has settled. */
export function syncSoon(db: Db, ownerId: string) {
	if (!isAvailable()) return;
	const waiting = (held.yapCardDavSoon ??= new Map());
	clearTimeout(waiting.get(ownerId));
	waiting.set(ownerId, setTimeout(() => tryRun(db, ownerId), AFTER_EDIT).unref());
}

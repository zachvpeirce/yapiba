/**
 * Runs ingest in the background while a Beeper token is set (stored encrypted in the database
 * or provided via `BEEPER_TOKEN` / `BEEPER_TOKEN_FILE`): everything on a timer, and one chat at
 * once as soon as Beeper says it changed (`live.ts`).
 */
import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/index.ts';
import { ingestState, user } from '../db/schema.ts';
import { announce } from '../feed.ts';
import { ownerUserId } from '../owner.ts';
import { activeBackend } from '../backend/active.ts';
import { BackendError, type Live, type MessageReader } from '../backend/index.ts';
import { ingest, ingestChats, type Known, type Options } from './ingest.ts';
import { linkCounts } from './link.ts';

const EVERY = 3 * 60_000;
/** Beeper reports one change several ways at once, so wait a moment and read once. */
const GATHER = 400;
/** With this many chats changed together, a full run is the cheaper way. */
const TOO_MANY = 25;
/** A run this recent already covers what happened before listening started. */
const COVERED = 10_000;
/** How soon a start that failed is tried again, doubling up to this. */
const START_AGAIN = 2000;
const START_LONGEST = 60_000;

/** True when a source of messages is connected, and not in practice mode. */
export async function isConfiguredFor(db: Db, ownerId: string): Promise<boolean> {
	return (await activeBackend(db, ownerId)).connected(db, ownerId);
}

/** Messaging belongs to one user: the owner, or on your own computer the local login. */
async function ownerOf(db: Db, dev: boolean) {
	// Someone signs in through a provider or, with these two set and no provider, by password.
	const signsIn =
		!!process.env.OIDC_ISSUER ||
		(!!process.env.BETTER_AUTH_SECRET && !!process.env.BETTER_AUTH_URL);
	if (!signsIn && !dev) return undefined;
	if (signsIn) return ownerUserId(db);
	const [found] = await db.select({ id: user.id }).from(user).where(eq(user.id, 'local-owner'));
	return found?.id;
}

/** Takes an earlier warning off the screen without calling the run a success yet. */
const clearTrouble = (db: Db, ownerId: string) =>
	db
		.update(ingestState)
		.set({ lastError: null, updatedAt: sql`now()` })
		.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.conversationId, '')));

/** The outcome of the last run as a whole, for the screen to show. */
async function note(db: Db, ownerId: string, lastError: string | null) {
	const values = { lastError, ...(!lastError && { lastSuccessAt: new Date() }) };
	await db
		.insert(ingestState)
		.values({ ownerId, conversationId: '', ...values })
		.onConflictDoUpdate({
			target: [ingestState.ownerId, ingestState.conversationId],
			set: { ...values, updatedAt: sql`now()` }
		});
}

/** What reads for this owner: the connected backend, or nothing. */
export async function readerFor(db: Db, ownerId: string): Promise<MessageReader | undefined> {
	return (await activeBackend(db, ownerId)).reader(db, ownerId);
}

/** Only our own words: anything else might quote a message or token. */
async function trouble(db: Db, ownerId: string, error: unknown) {
	const reason = error instanceof BackendError ? error.message : 'Messages could not be stored.';
	console.error('Messages:', reason, error instanceof Error ? error.name : '');
	await note(db, ownerId, reason);
}

/** Everything that is new, in every chat. */
export async function runOnce(
	db: Db,
	dev: boolean,
	options: Pick<Options, 'known' | 'between'> = {}
) {
	const ownerId = await ownerOf(db, dev);
	if (!ownerId) return;
	let api: MessageReader | undefined;
	try {
		api = await readerFor(db, ownerId);
	} catch (error) {
		await trouble(db, ownerId, error);
		return;
	}
	if (!api) return;
	try {
		const report = await ingest(db, ownerId, api, {
			...options,
			answered: () => clearTrouble(db, ownerId)
		});
		await note(db, ownerId, null);
		console.log(
			`Messages: ${report.chats} chats, ${report.messages} messages read, ${report.failed} failed.`
		);
	} catch (error) {
		await trouble(db, ownerId, error);
	}
	const n = await linkCounts(db, ownerId);
	console.log(
		`Contacts: ${n.linked} of ${n.handles} senders linked (${n.numbers} have a number); ` +
			`${n.contactsWithPhone} contacts have a phone.`
	);
}

/** Just the chats Beeper reported. Quiet in the log: this happens with every message. */
async function runChats(db: Db, dev: boolean, chatIds: string[], known: Known) {
	const ownerId = await ownerOf(db, dev);
	if (!ownerId) return;
	let api: MessageReader | undefined;
	try {
		api = await readerFor(db, ownerId);
	} catch (error) {
		await trouble(db, ownerId, error);
		return;
	}
	if (!api) return;
	try {
		const report = await ingestChats(db, ownerId, api, chatIds, known);
		if (report.read) await clearTrouble(db, ownerId);
	} catch (error) {
		await trouble(db, ownerId, error);
	}
}

/** Whether changes are heard as they happen, in our own words. */
export type FeedState = {
	state: 'off' | 'connecting' | 'listening' | 'trouble';
	/** Why it is not listening, where known. Never anything Beeper said. */
	reason?: string;
};

type IngestArgs = {
	db: () => Promise<Db>;
	dev: boolean;
	firstAfter: number;
	gather: number;
};

// Kept on globalThis so a dev-server reload does not start a second timer.
const held = globalThis as {
	yapBeeper?: { stop(): void; soon(): void; feed(): FeedState };
	yapBeeperLeader?: IngestArgs;
};

export const feedState = (): FeedState => held.yapBeeper?.feed() ?? { state: 'off' };

/** After a send, so the message is read back in seconds even if no event arrives. */
export const readSoon = () => held.yapBeeper?.soon();

export const stopIngest = () => {
	held.yapBeeper?.stop();
	held.yapBeeper = undefined;
};

/**
 * Re-checks token availability and restarts ingest after Beeper is connected or disconnected
 * in Settings. Only runs if this copy already won the one-writer lock (`startIngest` was called).
 */
export const refreshIngest = () => {
	const args = held.yapBeeperLeader;
	if (!args) return;
	startIngest(args.db, args.dev, { firstAfter: 0, gather: args.gather });
};

export function startIngest(
	db: () => Promise<Db>,
	dev: boolean,
	{ firstAfter = 5000, gather = GATHER, retryFirst = START_AGAIN } = {}
) {
	stopIngest();
	if (process.env.YAP_SAMPLE) return;
	held.yapBeeperLeader = { db, dev, firstAfter, gather };

	let stopped = false;
	let busy = false;
	let wantAll = false;
	let ranAllAt = 0;
	const changed = new Set<string>();
	const known: Known = {};
	let nextAll: ReturnType<typeof setTimeout> | undefined;
	let gathering: ReturnType<typeof setTimeout> | undefined;
	let afterSend: ReturnType<typeof setTimeout> | undefined;
	let live: Live | undefined;
	let feed: FeedState = { state: 'off' };
	let starting = false;
	let startAgain: ReturnType<typeof setTimeout> | undefined;
	let startWait = retryFirst;

	/** Reads what Beeper reported. Also called in the middle of a long full run. */
	async function readChanged(store: Db) {
		// Before the first full run there is nothing to go on, and that run reads them.
		if (!changed.size || !known.books) return changed.clear();
		const chatIds = [...changed];
		changed.clear();
		if (chatIds.length > TOO_MANY) {
			wantAll = true;
			return;
		}
		await runChats(store, dev, chatIds, known);
		announce();
	}

	/** One thing at a time. Anything asked for meanwhile is done before it rests. */
	async function work() {
		if (busy || stopped) return;
		busy = true;
		try {
			const store = await db();
			// Connected or signed in since the app started: listen from here on.
			if (!live && !startAgain) void boot();
			while (!stopped && (wantAll || changed.size)) {
				if (!wantAll) {
					await readChanged(store);
					continue;
				}
				wantAll = false;
				ranAllAt = Date.now();
				clearTimeout(nextAll);
				try {
					await runOnce(store, dev, { known, between: () => readChanged(store) });
				} finally {
					if (!stopped) nextAll = setTimeout(all, EVERY).unref();
				}
				announce();
			}
		} catch (error) {
			console.error('Messages timer:', error instanceof Error ? error.name : 'error');
		} finally {
			busy = false;
		}
	}

	function all() {
		wantAll = true;
		return work();
	}

	function begin(reader: MessageReader) {
		if (stopped) return;
		const source = reader.id === 'beeper' ? 'Beeper' : 'Matrix';
		/** Said once for each reason, not at every try. */
		let said: string | undefined;
		feed = { state: 'connecting' };
		live = reader.live({
			changed(chatId) {
				changed.add(chatId);
				// Not put off by each new one, so a busy chat cannot hold it up for ever.
				gathering ??= setTimeout(() => {
					gathering = undefined;
					work();
				}, gather).unref();
			},
			connected() {
				said = undefined;
				feed = { state: 'listening' };
				console.log(`Messages: ${source} will say when something changes.`);
				// The first run is already on its way: connecting at start must not bring it forward.
				if (ranAllAt && Date.now() - ranAllAt > COVERED) all();
			},
			disconnected() {
				feed = { state: 'connecting' };
				console.log(`Messages: ${source} stopped saying what changes. Checking on a timer.`);
			},
			failed(reason) {
				feed = { state: 'trouble', reason };
				if (reason !== said)
					console.error(`Messages: cannot hear changes from ${source}. ${reason}`);
				said = reason;
			}
		});
	}

	/** Starts listening. A failure, such as a database going down, is tried again. */
	async function boot() {
		if (starting || live || stopped) return;
		starting = true;
		clearTimeout(startAgain);
		startAgain = undefined;
		try {
			const store = await db();
			if (stopped) return;
			// Before the first sign-in there is no owner, and only a token from the settings applies.
			const reader = await readerFor(store, (await ownerOf(store, dev)) ?? '');
			if (reader && !stopped) begin(reader);
		} catch (error) {
			const name = error instanceof Error ? error.name : 'error';
			feed = { state: 'trouble', reason: 'Listening could not be started.' };
			console.error('Messages start:', name, 'Trying again.');
			if (stopped) return;
			startAgain = setTimeout(boot, startWait).unref();
			startWait = Math.min(startWait * 2, START_LONGEST);
		} finally {
			starting = false;
		}
	}

	held.yapBeeper = {
		soon() {
			clearTimeout(afterSend);
			afterSend = setTimeout(all, 3000).unref();
		},
		stop() {
			stopped = true;
			for (const timer of [nextAll, gathering, afterSend, startAgain]) clearTimeout(timer);
			live?.close();
			live = undefined;
		},
		feed: () => feed
	};

	// The timed read starts whether or not listening does.
	nextAll = setTimeout(all, firstAfter).unref();
	void boot();
}

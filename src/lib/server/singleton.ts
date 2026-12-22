/**
 * Only one running copy of the app may ingest, listen to Beeper or send scheduled messages.
 * The deployment already runs one copy; this is the backstop for a mistake .
 *
 * A Postgres advisory lock is held on a connection of its own. It is session-bound, so it goes
 * when that connection does. A copy that does not hold the lock still serves pages.
 * Without `DATABASE_URL` (the in-process database) there is nobody to compete with: always won.
 */
import postgres from 'postgres';

/** What the lock needs from a database connection. Real one below; a pretend one in tests. */
export type LockConnection = {
	/** Takes the lock if free; false if another connection has it. */
	tryLock(): Promise<boolean>;
	/** Says which session this is; a different answer than at the start means the lock is gone. */
	session(): Promise<string>;
	close(): Promise<void>;
};

/** Spells "yapi" in a number: the same on every copy and unlikely to clash with others. */
const LOCK_KEY = 0x79_61_70_69;

export function postgresLock(url: string): LockConnection {
	// One connection that is never recycled: the lock lives and dies with it.
	const sql = postgres(url, { max: 1, idle_timeout: 0, max_lifetime: null, connect_timeout: 10 });
	return {
		tryLock: async () => {
			const [row] = await sql<{ ok: boolean }[]>`select pg_try_advisory_lock(${LOCK_KEY}) as ok`;
			return row.ok;
		},
		session: async () => {
			const [row] = await sql<{ pid: number }[]>`select pg_backend_pid() as pid`;
			return String(row.pid);
		},
		close: () => sql.end({ timeout: 2 })
	};
}

export type LeaderOptions = {
	connect?: () => LockConnection;
	retryMs?: number;
	checkMs?: number;
	/** How long the lock may go unanswered before it counts as lost. A hung connection never says. */
	timeoutMs?: number;
	/** The lock was lost after being won. Starting timers again is not safe: the default exits. */
	onLost?: () => void;
};

type State = { held: boolean; stop: () => Promise<void> };
const global = globalThis as { yapLeader?: State };

/** True once this copy holds the lock. For `/readyz`. */
export const isLeader = () => global.yapLeader?.held === true;

/**
 * Calls `start` once this copy holds the lock, retrying until it does. Returns a function that
 * lets go of it. Safe to call again (a dev-server reload): the first call stays.
 */
export function runAsLeader(
	start: () => void,
	url: string | undefined = process.env.DATABASE_URL,
	{
		connect = () => postgresLock(url!),
		retryMs = 5000,
		checkMs = 5000,
		timeoutMs = 4000,
		onLost = () => {
			console.error('The lock on this database was lost, so this copy is stopping.');
			process.exit(1);
		}
	}: LeaderOptions = {}
): () => Promise<void> {
	if (global.yapLeader) return global.yapLeader.stop;
	const state: State = { held: false, stop: async () => {} };
	global.yapLeader = state;
	if (!url) {
		state.held = true;
		start();
		return state.stop;
	}

	let ended = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let connection: LockConnection | undefined;
	state.stop = async () => {
		ended = true;
		state.held = false;
		clearTimeout(timer);
		await connection?.close().catch(() => {});
		connection = undefined;
	};

	const attempt = async () => {
		if (ended) return;
		try {
			connection = connect();
			if (await connection.tryLock()) {
				const mine = await connection.session();
				state.held = true;
				console.log('This copy holds the lock, so it ingests and sends.');
				start();
				watch(connection, mine);
				return;
			}
			await connection.close().catch(() => {});
			connection = undefined;
		} catch (error) {
			// Only the kind of failure (such as ECONNREFUSED), never its text.
			const code = (error as { code?: unknown } | null)?.code;
			console.error('Lock:', typeof code === 'string' ? code : 'failed');
			await connection?.close().catch(() => {});
			connection = undefined;
		}
		timer = setTimeout(attempt, retryMs);
		timer.unref();
	};

	const watch = (held: LockConnection, mine: string) => {
		timer = setTimeout(async () => {
			if (ended) return;
			let same = false;
			let giveUp: ReturnType<typeof setTimeout> | undefined;
			try {
				// A connection that hangs, instead of closing, would never answer: that is lost too.
				const limit = new Promise<never>((_, no) => {
					giveUp = setTimeout(() => no(new Error('no answer')), timeoutMs);
				});
				same = (await Promise.race([held.session(), limit])) === mine;
			} catch {
				same = false;
			} finally {
				clearTimeout(giveUp);
			}
			if (same) return watch(held, mine);
			state.held = false;
			onLost();
		}, checkMs);
		timer.unref();
	};

	void attempt();
	return state.stop;
}

/** For tests: forget the copy that was started. */
export function resetLeader() {
	global.yapLeader = undefined;
}

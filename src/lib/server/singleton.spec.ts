import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetLeader, runAsLeader, isLeader, type LockConnection } from './singleton.ts';

/** A pretend database: one lock, and connections that can be cut. */
function pretend() {
	let owner: number | null = null;
	let next = 1;
	const made: { id: number; cut: boolean }[] = [];
	const connect = (): LockConnection => {
		const me = { id: next++, cut: false };
		made.push(me);
		return {
			tryLock: async () => {
				if (owner === null) owner = me.id;
				return owner === me.id;
			},
			session: async () => {
				if (me.cut) throw new Error('gone');
				return String(me.id);
			},
			close: async () => {
				if (owner === me.id) owner = null;
			}
		};
	};
	return { connect, made, free: () => (owner = null), cut: (i: number) => (made[i].cut = true) };
}

const settle = () => vi.advanceTimersByTimeAsync(1);

describe('runAsLeader', () => {
	afterEach(() => {
		resetLeader();
		vi.useRealTimers();
	});

	it('starts at once when there is no database server to compete on', async () => {
		const start = vi.fn();
		runAsLeader(start, undefined);
		expect(start).toHaveBeenCalledTimes(1);
		expect(isLeader()).toBe(true);
	});

	it('starts once, and only for the copy that wins the lock', async () => {
		vi.useFakeTimers();
		const db = pretend();
		const first = vi.fn();
		runAsLeader(first, 'postgres://x', { connect: db.connect, retryMs: 100, checkMs: 100 });
		await settle();
		expect(first).toHaveBeenCalledTimes(1);

		// A second copy (its own process in real life) cannot start, and keeps trying.
		resetLeader();
		const second = vi.fn();
		const stop = runAsLeader(second, 'postgres://x', {
			connect: db.connect,
			retryMs: 100,
			checkMs: 100
		});
		await vi.advanceTimersByTimeAsync(1000);
		expect(second).not.toHaveBeenCalled();
		expect(isLeader()).toBe(false);
		await stop();
	});

	it('takes over once the first copy lets go', async () => {
		vi.useFakeTimers();
		const db = pretend();
		const stopFirst = runAsLeader(vi.fn(), 'postgres://x', {
			connect: db.connect,
			retryMs: 100,
			checkMs: 100
		});
		await settle();
		resetLeader();
		const second = vi.fn();
		runAsLeader(second, 'postgres://x', { connect: db.connect, retryMs: 100, checkMs: 100 });
		await vi.advanceTimersByTimeAsync(300);
		expect(second).not.toHaveBeenCalled();
		await stopFirst();
		await vi.advanceTimersByTimeAsync(300);
		expect(second).toHaveBeenCalledTimes(1);
	});

	it('gives up when its connection drops, instead of carrying on without the lock', async () => {
		vi.useFakeTimers();
		const db = pretend();
		const onLost = vi.fn();
		runAsLeader(vi.fn(), 'postgres://x', {
			connect: db.connect,
			retryMs: 100,
			checkMs: 100,
			onLost
		});
		await settle();
		expect(isLeader()).toBe(true);
		db.cut(0);
		await vi.advanceTimersByTimeAsync(150);
		expect(onLost).toHaveBeenCalledTimes(1);
		expect(isLeader()).toBe(false);
	});

	it('counts a connection that never answers as lost', async () => {
		vi.useFakeTimers();
		const db = pretend();
		let hung = false;
		const connect = (): LockConnection => {
			const real = db.connect();
			return { ...real, session: () => (hung ? new Promise<string>(() => {}) : real.session()) };
		};
		const onLost = vi.fn();
		runAsLeader(vi.fn(), 'postgres://x', {
			connect,
			retryMs: 100,
			checkMs: 100,
			timeoutMs: 300,
			onLost
		});
		await settle();
		hung = true;
		await vi.advanceTimersByTimeAsync(150);
		expect(onLost).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(400);
		expect(onLost).toHaveBeenCalledTimes(1);
		expect(isLeader()).toBe(false);
	});

	it('keeps trying when the database is not there yet', async () => {
		vi.useFakeTimers();
		let up = false;
		const db = pretend();
		const connect = () => {
			if (!up) throw new Error('refused');
			return db.connect();
		};
		const start = vi.fn();
		runAsLeader(start, 'postgres://x', { connect, retryMs: 100, checkMs: 100 });
		await vi.advanceTimersByTimeAsync(350);
		expect(start).not.toHaveBeenCalled();
		up = true;
		await vi.advanceTimersByTimeAsync(150);
		expect(start).toHaveBeenCalledTimes(1);
	});
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDb } from './db/index.ts';
import { startSchedule, stopSchedule } from './schedule.ts';

describe('stopSchedule', () => {
	afterEach(() => vi.useRealTimers());

	it('starts no new turn after a stop', async () => {
		vi.useFakeTimers();
		const db = await openDb({});
		const open = vi.fn(() => Promise.resolve(db));
		startSchedule(open);
		await stopSchedule();
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(open).not.toHaveBeenCalled();
	});

	it('waits for a turn that is under way, so a message is not cut off', async () => {
		vi.useFakeTimers();
		const db = await openDb({});
		let release: (value: typeof db) => void = () => {};
		const open = vi.fn(() => new Promise<typeof db>((done) => (release = done)));
		startSchedule(open);
		await vi.advanceTimersByTimeAsync(5 * 60_000); // the first turn starts and waits on the database
		expect(open).toHaveBeenCalledTimes(1);

		let stopped = false;
		const stopping = stopSchedule(60_000).then(() => (stopped = true));
		await vi.advanceTimersByTimeAsync(1000);
		expect(stopped).toBe(false);
		release(db);
		await stopping;
		expect(stopped).toBe(true);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(open).toHaveBeenCalledTimes(1);
	});

	it('gives up after its patience when a turn never ends', async () => {
		vi.useFakeTimers();
		const db = await openDb({});
		startSchedule(() => new Promise<typeof db>(() => {}));
		await vi.advanceTimersByTimeAsync(5 * 60_000);
		let stopped = false;
		const stopping = stopSchedule(2000).then(() => (stopped = true));
		await vi.advanceTimersByTimeAsync(1999);
		expect(stopped).toBe(false);
		await vi.advanceTimersByTimeAsync(2);
		await stopping;
		expect(stopped).toBe(true);
	});
});

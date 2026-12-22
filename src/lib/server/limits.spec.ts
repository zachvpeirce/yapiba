import { describe, expect, it } from 'vitest';
import { memoryLimiter } from './limits.ts';

describe('memoryLimiter', () => {
	it('allows up to max in a window, then says when to come back', () => {
		const l = memoryLimiter();
		for (let i = 0; i < 3; i++) expect(l.hit('a', 3, 10_000, 1000).ok).toBe(true);
		expect(l.hit('a', 3, 10_000, 2000)).toEqual({ ok: false, retryAfter: 9 });
	});
	it('counts each key on its own, and starts again after the window', () => {
		const l = memoryLimiter();
		for (let i = 0; i < 4; i++) l.hit('a', 3, 10_000, 0);
		expect(l.hit('b', 3, 10_000, 0).ok).toBe(true);
		expect(l.hit('a', 3, 10_000, 10_001).ok).toBe(true);
	});
	it('peek does not count', () => {
		const l = memoryLimiter();
		for (let i = 0; i < 5; i++) expect(l.peek('a', 1, 1000, 0).ok).toBe(true);
	});
});

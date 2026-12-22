/**
 * A small rate limiter kept in this process. One copy of the app is the supported setup, so
 * memory is enough; `Limiter` is the shape to swap if that ever changes.
 */
export type Verdict = { ok: true } | { ok: false; retryAfter: number };

export interface Limiter {
	/** Counts one use of `key`, and says whether it is within `max` per `windowMs`. */
	hit(key: string, max: number, windowMs: number, now?: number): Verdict;
	/** Counts without recording: has `key` already used up `max`? */
	peek(key: string, max: number, windowMs: number, now?: number): Verdict;
}

export function memoryLimiter(): Limiter {
	const seen = new Map<string, { start: number; n: number; windowMs: number }>();
	let swept = 0;
	const sweep = (now: number) => {
		if (now - swept < 60_000) return;
		swept = now;
		for (const [key, e] of seen) if (now - e.start >= e.windowMs) seen.delete(key);
	};
	const read = (key: string, windowMs: number, now: number) => {
		sweep(now);
		let e = seen.get(key);
		if (!e || now - e.start >= windowMs) {
			e = { start: now, n: 0, windowMs };
			seen.set(key, e);
		}
		return e;
	};
	const verdict = (
		e: { start: number; n: number },
		max: number,
		windowMs: number,
		now: number
	): Verdict =>
		e.n <= max
			? { ok: true }
			: { ok: false, retryAfter: Math.max(1, Math.ceil((e.start + windowMs - now) / 1000)) };
	return {
		hit(key, max, windowMs, now = Date.now()) {
			const e = read(key, windowMs, now);
			e.n++;
			return verdict(e, max, windowMs, now);
		},
		peek(key, max, windowMs, now = Date.now()) {
			return verdict(read(key, windowMs, now), max, windowMs, now);
		}
	};
}

// Kept on globalThis so a dev-server reload does not start counting again.
const held = globalThis as { yapLimiter?: Limiter };
export const limiter = (held.yapLimiter ??= memoryLimiter());

export const LIMITS = {
	/** Every request from one address, a floor against hammering. A page makes a handful. */
	perAddress: { max: 600, windowMs: 60_000 },
	/** Wrong bearer tokens from one address. */
	badTokens: { max: 10, windowMs: 60_000 },
	/**
	 * Tries at signing in from one address: a password, a setup code, or starting at a provider.
	 * Better Auth's own few-per-ten-seconds limit stands too; this one bounds a patient guesser.
	 */
	signIn: { max: 20, windowMs: 15 * 60_000 },
	/** Swapping codes and refresh tokens at /token, from one address. */
	oauthToken: { max: 30, windowMs: 60_000 },
	/** Registering clients at /register, from one address. */
	oauthRegister: { max: 10, windowMs: 60_000 },
	/** Calls by one agent. */
	perAgent: { max: 300, windowMs: 60_000 }
} as const;

export const tooMany = (retryAfter: number) =>
	new Response('Too many requests. Try again in a moment.', {
		status: 429,
		headers: { 'retry-after': String(retryAfter) }
	});

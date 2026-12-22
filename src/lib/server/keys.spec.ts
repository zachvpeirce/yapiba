import { createCipheriv, createHash, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { needsReseal, open, seal, secretProblem } from './keys.ts';

const A = 'a'.repeat(8) + 'Bq7Zk2Lm9XvR4tYp0WnS5uJc3HdE6gFi';
const B = 'b-another-long-random-looking-secret-9f8e7d6c5b4a';

describe('sealed values', () => {
	it('open with the secret that sealed them, and with nothing else', () => {
		const sealed = seal('google-token', 'refresh-token', { BETTER_AUTH_SECRET: A });
		expect(open('google-token', sealed, { BETTER_AUTH_SECRET: A })).toBe('refresh-token');
		expect(() => open('google-token', sealed, { BETTER_AUTH_SECRET: B })).toThrow();
		expect(sealed.startsWith('v2.')).toBe(true);
		expect(sealed).not.toContain('refresh-token');
	});

	it('still open what was sealed before keys were separated', () => {
		const iv = randomBytes(12);
		const c = createCipheriv(
			'aes-256-gcm',
			createHash('sha256').update(`google-token:${A}`).digest(),
			iv
		);
		const body = Buffer.concat([c.update('old-token', 'utf8'), c.final()]);
		const old = [iv, c.getAuthTag(), body].map((b) => b.toString('base64')).join('.');
		expect(open('google-token', old, { BETTER_AUTH_SECRET: A })).toBe('old-token');
		expect(needsReseal(old, { BETTER_AUTH_SECRET: A })).toBe(true);
	});

	it('can change secret: the old one is kept as previous until everything is sealed again', () => {
		const sealed = seal('google-token', 't', { YAP_ENCRYPTION_KEY: A });
		const rotated = { YAP_ENCRYPTION_KEY: B, YAP_ENCRYPTION_KEY_PREVIOUS: A };
		expect(open('google-token', sealed, rotated)).toBe('t');
		expect(needsReseal(sealed, rotated)).toBe(true);
		const again = seal('google-token', open('google-token', sealed, rotated), rotated);
		expect(needsReseal(again, rotated)).toBe(false);
		expect(open('google-token', again, { YAP_ENCRYPTION_KEY: B })).toBe('t');
		// Without the previous secret the old value cannot be opened, and it says why.
		expect(() => open('google-token', sealed, { YAP_ENCRYPTION_KEY: B })).toThrow(
			/previous secret/
		);
	});

	it('opens values made with BETTER_AUTH_SECRET after YAP_ENCRYPTION_KEY is added', () => {
		const sealed = seal('google-token', 't', { BETTER_AUTH_SECRET: A });
		expect(open('google-token', sealed, { BETTER_AUTH_SECRET: A, YAP_ENCRYPTION_KEY: B })).toBe(
			't'
		);
	});
});

describe('secretProblem', () => {
	it('wants a long, varied secret', () => {
		expect(secretProblem(undefined)).toMatch(/not set/);
		expect(secretProblem('short')).toMatch(/shorter/);
		expect(secretProblem('x'.repeat(40))).toMatch(/random/);
		expect(secretProblem('abababababababababababababababab')).toMatch(/random/);
		expect(secretProblem(A)).toBeNull();
	});
});

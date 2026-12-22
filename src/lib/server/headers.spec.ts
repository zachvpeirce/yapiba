import { describe, expect, it } from 'vitest';
import { securityHeaders, withSecurityHeaders } from './headers.ts';

describe('security headers', () => {
	it('always sends the basics', () => {
		const h = securityHeaders('/people', {});
		expect(h['x-content-type-options']).toBe('nosniff');
		expect(h['x-frame-options']).toBe('DENY');
		// Never 'no-referrer': that makes a plain form post to this site arrive with "Origin: null",
		// which SvelteKit refuses (the Google connect form).
		expect(h['referrer-policy']).toBe('same-origin');
		expect(h['referrer-policy']).not.toBe('no-referrer');
		expect(h['cache-control']).toBeUndefined();
	});
	it('keeps data out of caches', () => {
		expect(securityHeaders('/api/records', {})['cache-control']).toBe('no-store');
		expect(securityHeaders('/mcp', {})['cache-control']).toBe('no-store');
	});
	it('sends HSTS only for an https address', () => {
		expect(
			securityHeaders('/', { BETTER_AUTH_URL: 'http://localhost:3000' })[
				'strict-transport-security'
			]
		).toBeUndefined();
		expect(
			securityHeaders('/', { BETTER_AUTH_URL: 'https://yap.example' })['strict-transport-security']
		).toBe('max-age=31536000');
	});
	it('does not overwrite a header that is already there, and survives a redirect', () => {
		const own = new Response('x', { headers: { 'x-frame-options': 'SAMEORIGIN' } });
		expect(withSecurityHeaders(own, '/', {}).headers.get('x-frame-options')).toBe('SAMEORIGIN');
		const redirect = Response.redirect('https://yap.example/login', 303);
		expect(withSecurityHeaders(redirect, '/', {}).headers.get('x-content-type-options')).toBe(
			'nosniff'
		);
	});
});

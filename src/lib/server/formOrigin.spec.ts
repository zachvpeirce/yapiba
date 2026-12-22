import { expect, it } from 'vitest';
import { needsOrigin, ownOrigin } from './formOrigin.ts';

const FORM = 'application/x-www-form-urlencoded; charset=utf-8';

it('fills in an origin only for a form post to /token that has none', () => {
	const req = (method: string, url: string, headers: Record<string, string>) => ({
		method,
		url,
		headers
	});
	expect(needsOrigin(req('POST', '/token', { 'content-type': FORM }))).toBe(true);
	expect(needsOrigin(req('POST', '/token?x=1', { 'content-type': FORM }))).toBe(true);
	expect(
		needsOrigin(req('POST', '/token', { 'content-type': FORM, origin: 'https://evil.example' }))
	).toBe(false);
	expect(needsOrigin(req('POST', '/token', { 'content-type': 'application/json' }))).toBe(false);
	expect(needsOrigin(req('POST', '/settings/general', { 'content-type': FORM }))).toBe(false);
	expect(needsOrigin(req('POST', '/token/x', { 'content-type': FORM }))).toBe(false);
	expect(needsOrigin(req('GET', '/token', { 'content-type': FORM }))).toBe(false);
});

it('names this server as adapter-node does', () => {
	expect(ownOrigin({ host: 'a.example' }, { ORIGIN: 'https://yap.example' })).toBe(
		'https://yap.example'
	);
	expect(ownOrigin({ host: 'a.example' }, {})).toBe('http://a.example');
	expect(
		ownOrigin(
			{ host: 'a.example', 'x-forwarded-proto': 'https' },
			{ PROTOCOL_HEADER: 'x-forwarded-proto' }
		)
	).toBe('https://a.example');
});

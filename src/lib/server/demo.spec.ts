import { afterEach, describe, expect, it } from 'vitest';
import { demoAnswer, isDemo, liveSettings, startDemo } from './demo.ts';
import { sendAllowed } from './live.ts';

afterEach(() => {
	delete (globalThis as { yapDemo?: boolean }).yapDemo;
});

describe('starting a demo', () => {
	it('is off unless asked for', () => {
		const env = {};
		expect(startDemo(env)).toBe(false);
		expect(isDemo()).toBe(false);
		expect(env).toEqual({});
	});

	it('turns on practice mode and keeps its data in a folder of its own', () => {
		const env: Record<string, string> = { YAP_DEMO: '1' };
		expect(startDemo(env)).toBe(true);
		expect(env.YAP_SAMPLE).toBe('1');
		expect(env.YAP_DATA_DIR).toContain('yapiba-demo-');
		expect(sendAllowed({ ...env, BEEPER_SEND_TOKEN: 'x', YAP_ALLOW_SEND: '1' })).toBe(false);
		// A second start in the same process is not refused for the folder it made itself.
		expect(startDemo(env)).toBe(true);
	});

	it.each([
		'DATABASE_URL',
		'DATABASE_URL_FILE',
		'YAP_DATA_DIR',
		'BEEPER_TOKEN',
		'BEEPER_URL',
		'GOOGLE_CLIENT_ID',
		'OIDC_ISSUER',
		'OWNER_EMAIL',
		'OWNER_BOOTSTRAP_PASSWORD',
		'YAP_MATRIX_URL',
		'YAP_MATRIX_TOKEN_FILE',
		'YAP_ENCRYPTION_KEY',
		'BETTER_AUTH_SECRET',
		'YAP_ALLOW_SEND'
	])('refuses to start with %s, naming it and not its value', (name) => {
		const env = { YAP_DEMO: '1', [name]: 'private-value' };
		expect(() => startDemo(env)).toThrow(name);
		expect(() => startDemo(env)).not.toThrow('private-value');
		expect(isDemo()).toBe(false);
	});

	it('does not mind empty settings or those of the server itself', () => {
		expect(
			liveSettings({ DATABASE_URL: '', ORIGIN: 'x', BETTER_AUTH_URL: 'x', PORT: '1' })
		).toEqual([]);
	});
});

describe('what a visitor may do', () => {
	const answer = (method: string, path: string) =>
		demoAnswer(method, new URL(path, 'http://demo.example'))?.status;

	it.each([
		['GET', '/'],
		['GET', '/messages'],
		['GET', '/api/drafts'],
		['POST', '/api/records'],
		['POST', '/api/messages'],
		['PATCH', '/api/drafts/1'],
		['DELETE', '/api/drafts/1'],
		['POST', '/settings/contacts?/saveTiers']
	])('lets %s %s through to the app', (method, path) => {
		expect(answer(method, path)).toBeUndefined();
	});

	it.each([
		['POST', '/api/providers'],
		['POST', '/api/providers/1/test'],
		['POST', '/api/local-agents'],
		['POST', '/api/agents'],
		['POST', '/api/rules'],
		['PATCH', '/api/rules/1'],
		['POST', '/api/beeper/setup'],
		['PUT', '/api/messages/file'],
		['POST', '/settings/contacts?/connect'],
		['POST', '/settings/contacts?/saveTiers&/connect'],
		['POST', '/mcp'],
		['GET', '/mcp'],
		['POST', '/api/auth/sign-in/social'],
		['GET', '/api/google/callback'],
		['POST', '/something/new']
	])('refuses %s %s', (method, path) => {
		expect(answer(method, path)).toBe(403);
	});

	it('is healthy, and has nothing to sign in to', () => {
		expect(answer('GET', '/healthz')).toBe(200);
		expect(answer('GET', '/readyz')).toBe(200);
		expect(answer('GET', '/login')).toBe(303);
	});
});

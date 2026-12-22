import { expect, it, vi } from 'vitest';
import { checkLive, enforceLive, liveBanner, liveCredentials, sendAllowed } from './live.ts';

const ORIGIN = 'https://yap.example';
const read = { BEEPER_TOKEN: 'made-up-read' };
const send = { BEEPER_SEND_TOKEN: 'made-up-send' };
const google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };

it('sends only with the token and the explicit switch', () => {
	expect(sendAllowed({})).toBe(false);
	expect(sendAllowed(send)).toBe(false);
	expect(sendAllowed({ YAP_ALLOW_SEND: '1' })).toBe(false);
	expect(sendAllowed({ ...send, YAP_ALLOW_SEND: 'yes' })).toBe(false);
	expect(sendAllowed({ ...send, YAP_ALLOW_SEND: '1' })).toBe(true);
	expect(sendAllowed({ ...send, YAP_ALLOW_SEND: '1', YAP_SAMPLE: '1' })).toBe(false);
});

it('finds live settings by name, and none in practice mode', () => {
	expect(liveCredentials({})).toEqual([]);
	expect(liveCredentials({ GOOGLE_CLIENT_ID: 'id' })).toEqual([]);
	expect(liveCredentials({ ...read, ...send, ...google })).toEqual([
		'BEEPER_TOKEN',
		'BEEPER_SEND_TOKEN',
		'GOOGLE_CLIENT_ID/SECRET'
	]);
	expect(liveCredentials({ ...read, YAP_SAMPLE: '1' })).toEqual([]);
});

it('says nothing without live settings, without YAP_ORIGIN, or at that address', () => {
	expect(checkLive({ YAP_ORIGIN: ORIGIN }).state).toBe('clear');
	expect(checkLive({ ...read, ...google }).state).toBe('clear');
	expect(checkLive({ ...read, BETTER_AUTH_URL: 'http://localhost:5173' }).state).toBe('clear');
	const there = { ...read, ...google, YAP_ORIGIN: ORIGIN };
	expect(checkLive({ ...there, BETTER_AUTH_URL: ORIGIN }).state).toBe('clear');
	expect(checkLive({ ...there, BETTER_AUTH_URL: `${ORIGIN}/` }).state).toBe('clear');
});

it('refuses live settings elsewhere unless YAP_LIVE=1, and then warns', () => {
	for (const where of [undefined, 'http://localhost:5173', `${ORIGIN}.other.example`]) {
		const env = { ...read, YAP_ORIGIN: ORIGIN, BETTER_AUTH_URL: where };
		expect(checkLive(env).state).toBe('refused');
		expect(() => enforceLive(env, () => {})).toThrow('YAP_LIVE=1');
		expect(checkLive({ ...env, YAP_LIVE: '1' }).state).toBe('warned');
	}
	expect(checkLive({ ...google, YAP_ORIGIN: ORIGIN }).state).toBe('refused');
	expect(checkLive({ ...send, YAP_ORIGIN: ORIGIN, YAP_LIVE: 'true' }).state).toBe('refused');
});

it('prints a loud line and gives a banner, without any value', () => {
	const log = vi.fn();
	const env = { ...read, ...send, YAP_ORIGIN: ORIGIN, YAP_LIVE: '1' };
	expect(enforceLive(env, log)).toContain('BEEPER_TOKEN');
	expect(log.mock.calls[0][0]).toContain('WARNING');
	expect(log.mock.calls[0][0]).not.toContain('made-up');
	expect(liveBanner(env)).toContain('Not the real app');
	expect(liveBanner(read)).toBeUndefined();
	expect(liveBanner({})).toBeUndefined();
	expect(enforceLive({}, log)).toBeUndefined();
});

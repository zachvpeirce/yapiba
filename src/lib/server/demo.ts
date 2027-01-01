/**
 * `YAP_DEMO=1`: the production build with made-up data and no sign-in, for anyone to look around.
 * It is practice mode (`YAP_SAMPLE`), so Beeper, Google, sending and the timers are off, and on top
 * of that: it will not start beside any setting of a real install, it keeps its data in a new
 * temporary folder, and visitors may write only what the screens need.
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

/**
 * Settings only a real install has. A demo is open to strangers, so none may be near it. Every
 * `YAP_` setting counts, so one added later does too, apart from the two a demo itself uses.
 */
const LIVE =
	/^(YAP_(?!DEMO$|SAMPLE$)|DATABASE_URL|BETTER_AUTH_SECRET|OWNER_|OIDC_|BEEPER_|GOOGLE_CLIENT_)/;

/** Who every visitor is. Practice data belongs to this account only. */
export const DEMO_USER = { id: 'demo-owner', name: 'Demo', email: 'demo@localhost' };

const state = globalThis as { yapDemo?: boolean };

export const isDemo = () => state.yapDemo === true;

/** The names, never the values, of settings that keep a demo from starting. */
export const liveSettings = (env: Env) =>
	Object.keys(env)
		.filter((name) => LIVE.test(name) && env[name])
		.sort();

/**
 * Run once at startup, after secret files are read. False when no demo was asked for; throws
 * rather than start one beside real data.
 */
export function startDemo(env: Env): boolean {
	if (env.YAP_DEMO !== '1') return false;
	// A dev server starts up again in the same process, with what the first start set.
	if (isDemo()) return true;
	const found = liveSettings(env);
	if (found.length) {
		throw new Error(
			`YAP_DEMO=1 is for practice data only, and will not start with ${found.join(', ')} set.`
		);
	}
	env.YAP_SAMPLE = '1';
	env.YAP_DATA_DIR = mkdtempSync(join(tmpdir(), 'yapiba-demo-'));
	state.yapDemo = true;
	return true;
}

/**
 * The writes a visitor may make: editing people and tasks, the message screens (sending is off in
 * practice mode), dismissing drafts and editing tiers. Deny by default: model endpoints, agents,
 * rules, tokens, uploads and account connections are not for strangers, and a new route is closed
 * until listed here.
 */
function mayWrite(method: string, path: string, search: string) {
	if (method === 'POST') {
		// Searching changes nothing; it is a POST to keep what was typed out of addresses.
		if (path === '/api/search') return true;
		if (path === '/api/records' || path === '/api/messages') return true;
		return path === '/settings/contacts' && search === '?/saveTiers';
	}
	return (method === 'PATCH' || method === 'DELETE') && /^\/api\/drafts\/[^/]+$/.test(path);
}

/** What the demo answers by itself; nothing for a request the app should handle as usual. */
export function demoAnswer(method: string, url: URL): Response | undefined {
	const path = url.pathname.replace(/(?<=.)\/+$/, '');
	// No login settings and no timers, so the usual checks would call it broken.
	if (path === '/healthz' || path === '/readyz') return new Response('ok');
	if (path === '/login') return new Response(null, { status: 303, headers: { location: '/' } });
	const reading = method === 'GET' || method === 'HEAD';
	const closed =
		path === '/mcp' ||
		path.startsWith('/api/auth/') ||
		path === '/api/google/callback' ||
		(!reading && !mayWrite(method, path, url.search));
	if (closed) return new Response('That is off in the demo.', { status: 403 });
}

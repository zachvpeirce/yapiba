/**
 * Two guards against a copy that is not the real app doing real things. A development checkout
 * that holds real Beeper or Google settings could read, send or edit through the real accounts.
 *
 * 1. Sending needs YAP_ALLOW_SEND=1 as well as the send token.
 * 2. When YAP_ORIGIN names the real app's address, live credentials on any other address stop the
 *    start, unless YAP_LIVE=1, and then a warning is printed and a banner is shown. With
 *    YAP_ORIGIN unset there is no second guard.
 */
import { rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

/*
 * The in-process database takes no lock of its own, and a second process opening it can damage
 * it. A running server leaves a file in the data folder and keeps it fresh, so a command-line
 * tool can tell, also from another container.
 */
const RUNNING = 'yapiba.running';
const BEAT = 5000;
const STALE = 20_000;
const beating = globalThis as { yapBeat?: ReturnType<typeof setInterval> };

/** Where the in-process database keeps its files, as `getDb` decides. None with a server. */
export const dataDir = (env: Env, dev: boolean) =>
	env.DATABASE_URL
		? undefined
		: (env.YAP_DATA_DIR ?? (dev ? (env.YAP_SAMPLE ? '.data/sample' : '.data/db') : undefined));

/** Call once the database is open: a new one must be made in an empty folder. */
export function markRunning(dir: string): void {
	if (beating.yapBeat) return;
	const file = join(dir, RUNNING);
	const beat = () => {
		try {
			writeFileSync(file, '');
		} catch (error) {
			console.error('Could not mark the data folder:', (error as NodeJS.ErrnoException).code);
		}
	};
	beat();
	beating.yapBeat = setInterval(beat, BEAT);
	beating.yapBeat.unref();
	process.once('exit', () => rmSync(file, { force: true }));
}

export function isRunning(dir: string, now = Date.now()): boolean {
	const found = statSync(join(dir, RUNNING), { throwIfNoEntry: false });
	return !!found && now - found.mtimeMs < STALE;
}

const on = (value: string | undefined) => value === '1';

/** Sending is on only with its token and its own switch, and never with practice data. */
export const sendAllowed = (env: Env) =>
	!!env.BEEPER_SEND_TOKEN && on(env.YAP_ALLOW_SEND) && !env.YAP_SAMPLE;

/** Which live settings are present. Names only, never values. */
export function liveCredentials(env: Env): string[] {
	if (env.YAP_SAMPLE) return [];
	const found: string[] = [];
	if (env.BEEPER_TOKEN) found.push('BEEPER_TOKEN');
	if (env.BEEPER_SEND_TOKEN) found.push('BEEPER_SEND_TOKEN');
	if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) found.push('GOOGLE_CLIENT_ID/SECRET');
	return found;
}

const originOf = (address: string | undefined) => {
	try {
		return address ? new URL(address).origin : '';
	} catch {
		return '';
	}
};

/** True when no real address is named, or this copy is at it. */
export const atRealAddress = (env: Env) =>
	!env.YAP_ORIGIN || originOf(env.BETTER_AUTH_URL) === originOf(env.YAP_ORIGIN);

export type LiveCheck =
	{ state: 'clear' } | { state: 'refused'; message: string } | { state: 'warned'; message: string };

/** What to do at startup. The message names the settings, never their values. */
export function checkLive(env: Env): LiveCheck {
	const found = liveCredentials(env);
	if (!found.length || atRealAddress(env)) return { state: 'clear' };
	const what = `Live settings (${found.join(', ')}) are set, but this is not ${env.YAP_ORIGIN}.`;
	if (!on(env.YAP_LIVE)) {
		return {
			state: 'refused',
			message: `${what} This copy could read or change real messages and contacts. Run \`npm run dev:sample\` instead. To go on anyway, set YAP_LIVE=1.`
		};
	}
	return {
		state: 'warned',
		message: `${what} YAP_LIVE=1 is set, so this copy is using real accounts.`
	};
}

/** Run once at startup: throws when refused, prints loudly when warned. Returns the banner text. */
export function enforceLive(env: Env, log: (line: string) => void = console.error) {
	const check = checkLive(env);
	if (check.state === 'refused') {
		log(`\n!!! Yapiba will not start. ${check.message}\n`);
		throw new Error(check.message);
	}
	if (check.state === 'warned') {
		log(`\n!!! WARNING: ${check.message}\n`);
		return check.message;
	}
	return undefined;
}

/** For the banner, once decided at startup. Empty when there is nothing to say. */
export const liveBanner = (env: Env) => {
	const check = checkLive(env);
	return check.state === 'warned'
		? 'Not the real app: this copy is using live Beeper or Google settings.'
		: undefined;
};

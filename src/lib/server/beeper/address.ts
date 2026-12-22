/**
 * Where Beeper may be. A token goes to whatever answers, and it opens every chat, so only this
 * computer, a private network, or the host named in `BEEPER_URL` is ever asked. Every client
 * here checks before each request.
 *
 * A name is looked up and every answer must be private. The request then looks the name up again,
 * so a name whose owner changes the answer in between is not caught: only the owner types names.
 */
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

type Env = Record<string, string | undefined>;

/**
 * Loopback, the private ranges, and 100.64.0.0/10, which private networks such as Tailscale use.
 * Link-local is left out: it holds cloud machines' own secrets.
 */
const PRIVATE = new BlockList();
PRIVATE.addSubnet('127.0.0.0', 8);
PRIVATE.addSubnet('10.0.0.0', 8);
PRIVATE.addSubnet('172.16.0.0', 12);
PRIVATE.addSubnet('192.168.0.0', 16);
PRIVATE.addSubnet('100.64.0.0', 10);
PRIVATE.addAddress('::1', 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');

/** An IPv4 address written as IPv6 is checked against the IPv4 ranges. */
const isPrivate = (ip: string) => PRIVATE.check(ip, isIP(ip) === 6 ? 'ipv6' : 'ipv4');

/** `scheme://host:port` from what was typed, or undefined where it is not a plain address. */
export function parseAddress(text: string): string | undefined {
	const typed = text.trim();
	let url: URL;
	try {
		url = new URL(typed.includes('://') ? typed : `http://${typed}`);
	} catch {
		return undefined;
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
	if (url.username || url.password || url.search || url.hash || url.pathname !== '/') {
		return undefined;
	}
	return url.origin;
}

export type Reach = 'ok' | 'refused' | 'unknown';

const names = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address);

/** `unknown`: the name could not be looked up, so nothing is there to ask. */
export async function reach(
	address: string,
	env: Env = process.env,
	resolve: (host: string) => Promise<string[]> = names
): Promise<Reach> {
	const parsed = parseAddress(address);
	if (!parsed) return 'refused';
	const { hostname } = new URL(parsed);
	const configured = env.BEEPER_URL && parseAddress(env.BEEPER_URL);
	if (configured && new URL(configured).hostname === hostname) return 'ok';
	const host = hostname.replace(/^\[|\]$/g, '');
	if (isIP(host)) return isPrivate(host) ? 'ok' : 'refused';
	let found: string[];
	try {
		found = await resolve(host);
	} catch {
		return 'unknown';
	}
	if (!found.length) return 'unknown';
	return found.every(isPrivate) ? 'ok' : 'refused';
}

export const REFUSED =
	'That Beeper address is not on this computer or a private network. To use it, set BEEPER_URL.';

/** A port alone means this computer. */
export const addressAt = (at: number | string) =>
	typeof at === 'number' ? `http://127.0.0.1:${at}` : at;

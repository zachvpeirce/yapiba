/**
 * Where the Matrix server is, from the environment. One typed in Settings is in `connection.ts`,
 * which also holds the sending switch.
 */
import { readFileSync } from 'node:fs';
import { atRealAddress } from '../live.ts';

type Env = Record<string, string | undefined>;

export type Bridge = { network: string; url: string };
export type MatrixConfig = {
	url: string;
	token: string;
	/** Each bridge's own address, for saying how its login is doing. */
	bridges: Bridge[];
	/** The bridges' provisioning secret. */
	secret?: string;
};

function secretFrom(env: Env, name: string): string | undefined {
	const direct = env[name]?.trim();
	if (direct) return direct;
	const file = env[`${name}_FILE`];
	if (!file) return undefined;
	try {
		return readFileSync(file, 'utf8').trim() || undefined;
	} catch {
		return undefined;
	}
}

const address = (text = '') => {
	try {
		const url = new URL(text.trim());
		if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
		if (url.username || url.password || url.search || url.hash) return undefined;
		return url.href.replace(/\/$/, '');
	} catch {
		return undefined;
	}
};

/** The bridges' addresses and secret, which only the environment names. */
export function matrixBridges(env: Env = process.env): Pick<MatrixConfig, 'bridges' | 'secret'> {
	// `whatsapp=http://whatsapp:29318,signal=http://signal:29328`
	const bridges = (env.YAP_MATRIX_BRIDGES ?? '').split(',').flatMap((entry) => {
		const at = entry.indexOf('=');
		const found = at > 0 ? address(entry.slice(at + 1)) : undefined;
		return found ? [{ network: entry.slice(0, at).trim(), url: found }] : [];
	});
	return { bridges, secret: secretFrom(env, 'YAP_MATRIX_PROVISIONING_SECRET') };
}

/** False on a copy away from `YAP_ORIGIN`, which may use a real server only with `YAP_LIVE=1`. */
export const liveHere = (env: Env) => atRealAddress(env) || env.YAP_LIVE === '1';

/**
 * The server named in the environment. Undefined unless both are set, never with practice data,
 * and not on a copy (`liveHere`).
 */
export function matrixConfig(env: Env = process.env): MatrixConfig | undefined {
	if (env.YAP_SAMPLE || !liveHere(env)) return undefined;
	const url = address(env.YAP_MATRIX_URL);
	const token = secretFrom(env, 'YAP_MATRIX_TOKEN');
	if (!url || !token) return undefined;
	return { url, token, ...matrixBridges(env) };
}

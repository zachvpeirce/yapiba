/**
 * Keys for what this app stores encrypted. One master secret gives a separate key for each
 * purpose (HKDF), so a key found for one use opens nothing else. Each sealed value says which
 * secret sealed it, so a secret can be replaced: put the new one first and keep the old one in
 * `YAP_ENCRYPTION_KEY_PREVIOUS` until everything has been sealed again.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;
export type Purpose =
	| 'google-token'
	| 'beeper-token'
	| 'matrix-token'
	| 'agent-provider-key'
	| 'push'
	| 'carddav-password';

/** Secrets that may open or seal, newest first. */
function secrets(env: Env): string[] {
	const first = env.YAP_ENCRYPTION_KEY?.trim() || env.BETTER_AUTH_SECRET?.trim() || fileSecret(env);
	const older = (env.YAP_ENCRYPTION_KEY_PREVIOUS ?? '').split(',').map((s) => s.trim());
	// A deployment that used BETTER_AUTH_SECRET before YAP_ENCRYPTION_KEY was set can still open.
	const was = env.YAP_ENCRYPTION_KEY?.trim() ? [env.BETTER_AUTH_SECRET?.trim() ?? ''] : [];
	return [first, ...older, ...was].filter((s, i, all) => s && all.indexOf(s) === i);
}

// On your own computer, with no login secret, a key file beside the data.
function fileSecret(env: Env): string {
	const dir = env.YAP_DATA_DIR ?? '.data';
	const file = join(dir, 'google.key');
	try {
		return readFileSync(file, 'utf8');
	} catch {
		const made = randomBytes(32).toString('base64');
		mkdirSync(dir, { recursive: true });
		writeFileSync(file, made, { mode: 0o600, flag: 'wx' });
		return made;
	}
}

const keyId = (secret: string) =>
	createHash('sha256').update(`id:${secret}`).digest('hex').slice(0, 8);
const derive = (secret: string, purpose: Purpose) =>
	Buffer.from(hkdfSync('sha256', secret, 'yapiba', `yap:${purpose}`, 32));
/** How values were sealed before keys were separated. They still open. */
const legacy = (secret: string, purpose: Purpose) =>
	createHash('sha256')
		.update(`${purpose === 'google-token' ? 'google-token' : purpose}:${secret}`)
		.digest();

const b64 = (b: Buffer) => b.toString('base64');

export function seal(purpose: Purpose, text: string, env: Env = process.env): string {
	const [secret] = secrets(env);
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', derive(secret, purpose), iv);
	const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
	return ['v2', keyId(secret), b64(iv), b64(cipher.getAuthTag()), b64(body)].join('.');
}

function decrypt(key: Buffer, iv: Buffer, tag: Buffer, body: Buffer): string {
	const decipher = createDecipheriv('aes-256-gcm', key, iv);
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
}

export function open(purpose: Purpose, sealed: string, env: Env = process.env): string {
	const all = secrets(env);
	const parts = sealed.split('.');
	if (parts[0] === 'v2' && parts.length === 5) {
		const [, id, ...rest] = parts;
		const [iv, tag, body] = rest.map((s) => Buffer.from(s, 'base64'));
		const secret = all.find((s) => keyId(s) === id);
		if (!secret) throw new Error('No key for this value. Is a previous secret missing?');
		return decrypt(derive(secret, purpose), iv, tag, body);
	}
	const [iv, tag, body] = parts.map((s) => Buffer.from(s, 'base64'));
	for (const secret of all) {
		try {
			return decrypt(legacy(secret, purpose), iv, tag, body);
		} catch {
			// Try the next secret.
		}
	}
	throw new Error('No key opens this value.');
}

/** True when a value was sealed the old way or with a secret that is no longer the newest. */
export function needsReseal(sealed: string, env: Env = process.env): boolean {
	const [secret] = secrets(env);
	const parts = sealed.split('.');
	return !(parts[0] === 'v2' && parts[1] === keyId(secret));
}

const KNOWN_WEAK = /^(change-?me|secret|password|test|example|placeholder|x+|0+|1+)$/i;

/** Rough checks on a login secret: at least 32 characters, not one repeated, not a placeholder. */
export function secretProblem(secret: string | undefined): string | null {
	if (!secret) return 'BETTER_AUTH_SECRET is not set';
	if (secret.length < 32) return 'BETTER_AUTH_SECRET is shorter than 32 characters';
	if (KNOWN_WEAK.test(secret) || new Set(secret).size < 8)
		return 'BETTER_AUTH_SECRET is not random enough';
	return null;
}

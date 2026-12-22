/**
 * Docker secrets arrive as files. `NAME_FILE=/run/secrets/x` fills in `NAME`.
 * ORIGIN and the other Node server settings are read before this runs, so they are not here.
 */
import { readFileSync } from 'node:fs';

const FROM_FILE = [
	'DATABASE_URL',
	'OIDC_ISSUER',
	'OIDC_CLIENT_ID',
	'OIDC_CLIENT_SECRET',
	'BETTER_AUTH_SECRET',
	'YAP_ENCRYPTION_KEY',
	'YAP_ENCRYPTION_KEY_PREVIOUS',
	'BETTER_AUTH_URL',
	'OWNER_EMAIL',
	'OWNER_BOOTSTRAP_PASSWORD',
	'OWNER_SUB',
	'GOOGLE_CLIENT_ID',
	'GOOGLE_CLIENT_SECRET',
	'BEEPER_TOKEN',
	'BEEPER_SEND_TOKEN'
];

export function readSecretFiles(env: Record<string, string | undefined>): void {
	for (const name of FROM_FILE) {
		const path = env[`${name}_FILE`];
		if (!path) continue;
		const value = readFileSync(path, 'utf8').trim();
		if (!value) throw new Error(`${name}_FILE points to an empty file.`);
		// The same value is fine: the dev server starts up again in the same process.
		if (env[name] && env[name] !== value) {
			throw new Error(`Set ${name} or ${name}_FILE, not both.`);
		}
		env[name] = value;
	}
}

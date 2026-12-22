import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { readSecretFiles } from './secrets.ts';

const dir = mkdtempSync(join(tmpdir(), 'yap-secrets-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const file = (name: string, text: string) => {
	const path = join(dir, name);
	writeFileSync(path, text);
	return path;
};

describe('readSecretFiles', () => {
	it('fills a setting from its file, without the trailing newline', () => {
		const env: Record<string, string | undefined> = {
			BETTER_AUTH_SECRET_FILE: file('auth', 'made-up-value\n')
		};
		readSecretFiles(env);
		expect(env.BETTER_AUTH_SECRET).toBe('made-up-value');
	});

	it('leaves settings alone when no file is named', () => {
		const env = { DATABASE_URL: 'postgres://example', OIDC_ISSUER_FILE: '' };
		readSecretFiles(env);
		expect(env).toEqual({ DATABASE_URL: 'postgres://example', OIDC_ISSUER_FILE: '' });
	});

	it('refuses a value and a file together', () => {
		const env = { OWNER_EMAIL: 'a@example.com', OWNER_EMAIL_FILE: file('owner', 'b@example.com') };
		expect(() => readSecretFiles(env)).toThrow('not both');
	});

	it('can run twice, as a dev server that reloads does', () => {
		const env = { OWNER_EMAIL_FILE: file('twice', 'a@example.com') };
		readSecretFiles(env);
		readSecretFiles(env);
		expect(env).toHaveProperty('OWNER_EMAIL', 'a@example.com');
	});

	it('refuses an empty or missing file', () => {
		expect(() => readSecretFiles({ DATABASE_URL_FILE: file('empty', '\n') })).toThrow('empty');
		expect(() => readSecretFiles({ DATABASE_URL_FILE: join(dir, 'nowhere') })).toThrow('ENOENT');
	});
});

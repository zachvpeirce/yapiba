/**
 * Verifies that `package.json` holds a valid SemVer `MAJOR.MINOR.PATCH` version, that
 * `package-lock.json` matches it, and (when a git tag is passed or `GITHUB_REF_TYPE=tag`) that
 * the release tag `vX.Y.Z` matches `package.json`.
 *
 * Usage:
 *   npm run version:check-tag
 *   npm run version:check-tag -- v0.1.0
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkTagMatchesVersion, normalizeVersion } from '../src/lib/version.ts';

const root = process.cwd();
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string };
const pkgVersion = pkg.version ?? '';

const normalized = normalizeVersion(pkgVersion);
if (!normalized) {
	console.error(`package.json version "${pkgVersion}" must be valid MAJOR.MINOR.PATCH.`);
	process.exit(1);
}

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')) as {
	version?: string;
	packages?: Record<string, { version?: string }>;
};
if (lock.version !== normalized || lock.packages?.['']?.version !== normalized) {
	console.error(
		`package-lock.json version ("${lock.version}" / "${lock.packages?.['']?.version}") does not match package.json ("${normalized}").`
	);
	process.exit(1);
}

const tag =
	process.argv[2]?.trim() ||
	(process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME?.trim() : '');

if (tag) {
	const check = checkTagMatchesVersion(tag, normalized);
	if (!check.ok) {
		console.error(check.reason);
		process.exit(1);
	}
	console.log(`Release tag ${tag} matches package.json (${normalized}).`);
} else {
	console.log(`Version OK: ${normalized}`);
}

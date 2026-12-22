/**
 * Server-side build and container version metadata.
 * Reads `package.json` as the baseline and honors container build env vars (`APP_VERSION`,
 * `APP_COMMIT`, `APP_BUILT_AT`) injected by the Dockerfile / CI workflow.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeVersion, shortCommit, type BuildInfo } from '../version.ts';

let cachedPkgVersion: string | undefined;

export function readPackageVersion(): string {
	if (cachedPkgVersion) return cachedPkgVersion;
	const candidates = [
		join(process.cwd(), 'package.json'),
		new URL('../../../package.json', import.meta.url)
	];
	for (const candidate of candidates) {
		try {
			if (typeof candidate === 'string' && !existsSync(candidate)) continue;
			const parsed = JSON.parse(readFileSync(candidate, 'utf8')) as { version?: unknown };
			if (typeof parsed.version === 'string' && parsed.version.trim()) {
				cachedPkgVersion = parsed.version.trim();
				return cachedPkgVersion;
			}
		} catch {
			// Try the next location.
		}
	}
	return '0.0.0';
}

function parseBuiltAt(raw: string | undefined): string | null {
	const trimmed = raw?.trim();
	if (!trimmed) return null;
	const parsed = Date.parse(trimmed);
	if (Number.isNaN(parsed)) return null;
	return new Date(parsed).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/** Pure resolver for build info, testable with custom env maps. */
export function resolveBuildInfo(
	env: Record<string, string | undefined> = process.env,
	dev = false,
	pkgVersion = readPackageVersion()
): BuildInfo {
	const raw = env.APP_VERSION?.trim() || pkgVersion;
	const version = normalizeVersion(raw) ?? raw.replace(/^v/i, '');
	return {
		version,
		tag: `v${version}`,
		commit: shortCommit(env.APP_COMMIT),
		builtAt: parseBuiltAt(env.APP_BUILT_AT),
		dev
	};
}

export function getBuildInfo(dev = false): BuildInfo {
	return resolveBuildInfo(process.env, dev);
}

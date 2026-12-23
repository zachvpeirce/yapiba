/**
 * Semantic versioning (`MAJOR.MINOR.PATCH`) helpers shared by the app, tests, and release scripts.
 * `package.json`'s `version` is the single source of truth; release tags are `vMAJOR.MINOR.PATCH`.
 */

export interface Semver {
	major: number;
	minor: number;
	patch: number;
}

export interface BuildInfo {
	/** Normalized SemVer without a leading `v`, e.g. `0.1.0`. */
	version: string;
	/** Matching release tag format, e.g. `v0.1.0`. */
	tag: string;
	/** Short 7-character git commit SHA when injected at container build time. */
	commit: string | null;
	/** ISO-8601 UTC build timestamp when injected at container build time. */
	builtAt: string | null;
	/** True while running under `vite dev`. */
	dev: boolean;
}

export type BumpKind = 'patch' | 'minor' | 'major';

const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;

/** Parses `X.Y.Z` or `vX.Y.Z`. Returns `null` if not strict `MAJOR.MINOR.PATCH`. */
export function parseSemver(raw: string): Semver | null {
	const cleaned = raw.trim().replace(/^v/i, '');
	const m = SEMVER_RE.exec(cleaned);
	if (!m) return null;
	return {
		major: Number(m[1]),
		minor: Number(m[2]),
		patch: Number(m[3])
	};
}

/** Strips any leading `v` and validates `MAJOR.MINOR.PATCH`. */
export function normalizeVersion(raw: string): string | null {
	const parsed = parseSemver(raw);
	if (!parsed) return null;
	return `${parsed.major}.${parsed.minor}.${parsed.patch}`;
}

/** Compares two `MAJOR.MINOR.PATCH` versions: negative if `a < b`, 0 if equal, positive if `a > b`. */
export function compareSemver(a: string, b: string): number {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (!pa || !pb) throw new Error(`Invalid SemVer comparison: "${a}" vs "${b}"`);
	if (pa.major !== pb.major) return pa.major - pb.major;
	if (pa.minor !== pb.minor) return pa.minor - pb.minor;
	return pa.patch - pb.patch;
}

/**
 * Computes the next version from `current` given `patch`, `minor`, `major`, or an explicit `X.Y.Z`.
 * Explicit versions must be valid `MAJOR.MINOR.PATCH` and strictly higher than `current`.
 */
export function bumpVersion(current: string, target: BumpKind | string): string {
	const parsed = parseSemver(current);
	if (!parsed) throw new Error(`Current version "${current}" is not valid MAJOR.MINOR.PATCH.`);
	if (target === 'patch') return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
	if (target === 'minor') return `${parsed.major}.${parsed.minor + 1}.0`;
	if (target === 'major') return `${parsed.major + 1}.0.0`;

	const next = normalizeVersion(target);
	if (!next) {
		throw new Error(
			`Target "${target}" must be "patch", "minor", "major", or an explicit MAJOR.MINOR.PATCH version.`
		);
	}
	if (compareSemver(next, `${parsed.major}.${parsed.minor}.${parsed.patch}`) <= 0) {
		throw new Error(`New version ${next} must be greater than current version ${current}.`);
	}
	return next;
}

/** Checks that a git tag (`vX.Y.Z`) is valid SemVer and matches `package.json`'s `version`. */
export function checkTagMatchesVersion(
	tag: string,
	packageVersion: string
): { ok: true; version: string } | { ok: false; reason: string } {
	const trimmedTag = tag.trim();
	const pkgNorm = normalizeVersion(packageVersion);
	if (!pkgNorm) {
		return {
			ok: false,
			reason: `package.json version "${packageVersion}" is not valid MAJOR.MINOR.PATCH.`
		};
	}
	if (!trimmedTag.startsWith('v')) {
		return {
			ok: false,
			reason: `Release tag "${trimmedTag}" must start with "v" (e.g. v${pkgNorm}).`
		};
	}
	const tagNorm = normalizeVersion(trimmedTag.slice(1));
	if (!tagNorm) {
		return {
			ok: false,
			reason: `Release tag "${trimmedTag}" is not valid vMAJOR.MINOR.PATCH.`
		};
	}
	if (tagNorm !== pkgNorm) {
		return {
			ok: false,
			reason: `Release tag "${trimmedTag}" does not match package.json version "${pkgNorm}".`
		};
	}
	return { ok: true, version: pkgNorm };
}

/**
 * The highest `vMAJOR.MINOR.PATCH` tag in the list, or `null` if there is none. Other tags are
 * ignored. The release workflow gives the `latest` image tag only to this one.
 */
export function newestReleaseTag(tags: string[]): string | null {
	const releases = tags
		.map((tag) => tag.trim())
		.filter((tag) => tag.startsWith('v') && parseSemver(tag));
	return releases.sort(compareSemver).at(-1) ?? null;
}

/** Normalizes a git SHA to a lowercase 7-character short hash, or `null` if empty/invalid. */
export function shortCommit(raw: string | null | undefined): string | null {
	const trimmed = raw?.trim() ?? '';
	if (!trimmed || !COMMIT_RE.test(trimmed)) return null;
	return trimmed.slice(0, 7).toLowerCase();
}

/** Compact label for UI badges and startup logs, e.g. `v0.1.0`, `v0.1.0 · 2382f6a`, `v0.1.0 (dev)`. */
export function formatBuildLabel(info: BuildInfo): string {
	const parts = [info.tag];
	if (info.commit) parts.push(info.commit);
	const base = parts.join(' · ');
	return info.dev ? `${base} (dev)` : base;
}

/** Full tooltip / hover text with version, commit, and build timestamp when present. */
export function formatBuildTooltip(info: BuildInfo): string {
	const parts = [`Yapiba ${info.tag}`];
	if (info.commit) parts.push(`commit ${info.commit}`);
	if (info.builtAt) parts.push(`built ${info.builtAt}`);
	if (info.dev) parts.push('development');
	return parts.join(' · ');
}

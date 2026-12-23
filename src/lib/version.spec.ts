import { describe, expect, it } from 'vitest';
import {
	bumpVersion,
	checkTagMatchesVersion,
	compareSemver,
	formatBuildLabel,
	formatBuildTooltip,
	newestReleaseTag,
	normalizeVersion,
	parseSemver,
	shortCommit
} from './version.ts';
import { readPackageVersion, resolveBuildInfo } from './server/version.ts';

describe('version helpers', () => {
	it('parses and normalizes strict MAJOR.MINOR.PATCH versions', () => {
		expect(parseSemver('0.1.0')).toEqual({ major: 0, minor: 1, patch: 0 });
		expect(parseSemver('v1.23.4')).toEqual({ major: 1, minor: 23, patch: 4 });
		expect(parseSemver('01.2.3')).toBeNull();
		expect(parseSemver('1.2')).toBeNull();
		expect(parseSemver('latest')).toBeNull();
		expect(normalizeVersion('v0.2.5')).toBe('0.2.5');
		expect(normalizeVersion('bad')).toBeNull();
	});

	it('compares and bumps SemVer versions', () => {
		expect(compareSemver('0.1.0', '0.1.1')).toBeLessThan(0);
		expect(compareSemver('0.2.0', '0.1.9')).toBeGreaterThan(0);
		expect(compareSemver('1.0.0', '1.0.0')).toBe(0);

		expect(bumpVersion('0.1.0', 'patch')).toBe('0.1.1');
		expect(bumpVersion('0.1.4', 'minor')).toBe('0.2.0');
		expect(bumpVersion('0.4.2', 'major')).toBe('1.0.0');
		expect(bumpVersion('0.1.0', '0.3.0')).toBe('0.3.0');
		expect(bumpVersion('0.1.0', 'v0.3.0')).toBe('0.3.0');

		expect(() => bumpVersion('0.2.0', '0.2.0')).toThrow(/greater/);
		expect(() => bumpVersion('0.2.0', '0.1.9')).toThrow(/greater/);
		expect(() => bumpVersion('0.2.0', 'banana')).toThrow(/MAJOR\.MINOR\.PATCH/);
	});

	it('checks release tags against package.json version', () => {
		expect(checkTagMatchesVersion('v0.1.0', '0.1.0')).toEqual({ ok: true, version: '0.1.0' });
		expect(checkTagMatchesVersion('0.1.0', '0.1.0').ok).toBe(false);
		expect(checkTagMatchesVersion('v0.2.0', '0.1.0').ok).toBe(false);
		expect(checkTagMatchesVersion('v0.1', '0.1.0').ok).toBe(false);
	});

	it('picks the newest release tag by number, not by text or order', () => {
		expect(newestReleaseTag(['v0.10.0', 'v0.9.0', 'v0.2.1'])).toBe('v0.10.0');
		expect(newestReleaseTag(['v1.0.0', 'v0.9.9'])).toBe('v1.0.0');
		expect(newestReleaseTag(['v0.1.0', 'v9.0.0-rc1', 'vnext', '2.0.0'])).toBe('v0.1.0');
		expect(newestReleaseTag([])).toBeNull();
	});

	it('normalizes commit SHAs and formats display labels', () => {
		expect(shortCommit('2382F6A1234567890')).toBe('2382f6a');
		expect(shortCommit('not-a-sha')).toBeNull();
		expect(shortCommit('')).toBeNull();

		expect(
			formatBuildLabel({
				version: '0.1.0',
				tag: 'v0.1.0',
				commit: null,
				builtAt: null,
				dev: false
			})
		).toBe('v0.1.0');
		expect(
			formatBuildLabel({
				version: '0.1.0',
				tag: 'v0.1.0',
				commit: '2382f6a',
				builtAt: '2026-12-15T21:00:00Z',
				dev: false
			})
		).toBe('v0.1.0 · 2382f6a');
		expect(
			formatBuildLabel({
				version: '0.1.0',
				tag: 'v0.1.0',
				commit: null,
				builtAt: null,
				dev: true
			})
		).toBe('v0.1.0 (dev)');
		expect(
			formatBuildTooltip({
				version: '0.1.0',
				tag: 'v0.1.0',
				commit: '2382f6a',
				builtAt: '2026-12-15T21:00:00Z',
				dev: false
			})
		).toBe('Yapiba v0.1.0 · commit 2382f6a · built 2026-12-15T21:00:00Z');
	});

	it('resolves server build info from env vars with package.json fallback', () => {
		expect(normalizeVersion(readPackageVersion())).not.toBeNull();

		expect(
			resolveBuildInfo(
				{
					APP_VERSION: 'v0.2.0',
					APP_COMMIT: 'abcdef1234567890',
					APP_BUILT_AT: '2026-12-15T21:30:00.000Z'
				},
				false,
				'0.1.0'
			)
		).toEqual({
			version: '0.2.0',
			tag: 'v0.2.0',
			commit: 'abcdef1',
			builtAt: '2026-12-15T21:30:00Z',
			dev: false
		});

		expect(resolveBuildInfo({ APP_BUILT_AT: 'not-a-date' }, true, '0.1.0')).toEqual({
			version: '0.1.0',
			tag: 'v0.1.0',
			commit: null,
			builtAt: null,
			dev: true
		});
	});
});

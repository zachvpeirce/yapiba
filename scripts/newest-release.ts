/**
 * Says whether a tag is the newest release, for the workflow to decide who gets `latest`.
 * Only tags on the given branch count, so a tag that was never released cannot hold it back.
 *
 * Prints `newest=true` or `newest=false`.
 *
 * Usage:
 *   node --experimental-strip-types scripts/newest-release.ts v0.2.0 origin/main
 */
import { execFileSync } from 'node:child_process';
import { newestReleaseTag } from '../src/lib/version.ts';

const [tag, branch] = process.argv.slice(2);
if (!tag || !branch) {
	console.error('Usage: newest-release.ts <tag> <branch>');
	process.exit(1);
}

const tags = execFileSync('git', ['tag', '--list', 'v*', '--merged', branch], { encoding: 'utf8' });
console.log(`newest=${newestReleaseTag(tags.split('\n')) === tag}`);

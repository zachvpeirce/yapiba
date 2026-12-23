/**
 * Bumps the app version in `package.json` and `package-lock.json`, commits the bump, and creates
 * an annotated `vX.Y.Z` git tag so deployments produce an identifiable container image.
 *
 * Never pushes automatically: ask the user before pushing or deploying.
 *
 * Usage:
 *   npm run release -- patch
 *   npm run release -- minor
 *   npm run release -- major
 *   npm run release -- 0.2.0
 *   npm run release -- --tag-current
 *   npm run release -- patch --dry-run
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bumpVersion, normalizeVersion } from '../src/lib/version.ts';

function git(args: string[]): string {
	return execFileSync('git', args, { encoding: 'utf8' }).trim();
}

function usage(): never {
	console.error(
		[
			'Usage: npm run release -- <patch|minor|major|X.Y.Z|--tag-current> [--dry-run] [--allow-branch]',
			'',
			'Examples:',
			'  npm run release -- patch          # 0.1.0 -> 0.1.1, commit + tag v0.1.1',
			'  npm run release -- minor          # 0.1.0 -> 0.2.0, commit + tag v0.2.0',
			'  npm run release -- --tag-current  # tag current package.json version without bumping',
			'  npm run release -- patch --dry-run'
		].join('\n')
	);
	process.exit(1);
}

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith('--')));
const positional = args.filter((a) => !a.startsWith('--'));

const dryRun = flags.has('--dry-run');
const allowBranch = flags.has('--allow-branch');
const tagCurrent = flags.has('--tag-current');
const target = positional[0];

if ((!tagCurrent && !target) || (tagCurrent && target) || positional.length > 1) {
	usage();
}

const root = process.cwd();
const pkgPath = join(root, 'package.json');
const lockPath = join(root, 'package-lock.json');

const pkgRaw = readFileSync(pkgPath, 'utf8');
const pkg = JSON.parse(pkgRaw) as { version?: string };
const current = normalizeVersion(pkg.version ?? '');
if (!current) {
	console.error(`Current package.json version "${pkg.version}" is not valid MAJOR.MINOR.PATCH.`);
	process.exit(1);
}

let next: string;
try {
	next = tagCurrent ? current : bumpVersion(current, target);
} catch (err) {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
}

const tag = `v${next}`;

// Pre-flight git checks.
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
if (!allowBranch && branch !== 'main') {
	console.error(
		`Refusing to cut a release from branch "${branch}". Merge to main first (or pass --allow-branch).`
	);
	process.exit(1);
}

const dirty = git(['status', '--porcelain', '--untracked-files=no']);
if (dirty) {
	console.error('Working tree has uncommitted changes. Commit or stash them before releasing.');
	process.exit(1);
}

let tagExists = false;
try {
	git(['rev-parse', '-q', '--verify', `refs/tags/${tag}`]);
	tagExists = true;
} catch {
	tagExists = false;
}
if (tagExists) {
	console.error(`Tag ${tag} already exists.`);
	process.exit(1);
}

if (dryRun) {
	if (tagCurrent) {
		console.log(`[dry-run] Would create annotated tag ${tag} on ${branch} (no version bump).`);
	} else {
		console.log(
			`[dry-run] Would bump ${current} -> ${next}, commit "Release ${tag}", and tag ${tag}.`
		);
	}
	process.exit(0);
}

if (!tagCurrent) {
	const updatedPkg = pkgRaw.replace(/("version"\s*:\s*")([^"]+)(")/, `$1${next}$3`);
	writeFileSync(pkgPath, updatedPkg, 'utf8');

	const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
		version?: string;
		packages?: Record<string, { version?: string }>;
	};
	lock.version = next;
	if (lock.packages?.['']) lock.packages[''].version = next;
	writeFileSync(lockPath, `${JSON.stringify(lock, null, '\t')}\n`, 'utf8');

	git(['add', 'package.json', 'package-lock.json']);
	git(['commit', '-m', `Release ${tag}`]);
}

git(['tag', '-a', tag, '-m', `Release ${tag}`]);

console.log(
	tagCurrent
		? `Created annotated tag ${tag} on ${branch}.`
		: `Bumped ${current} -> ${next}, committed "Release ${tag}", and created annotated tag ${tag}.`
);
console.log('');
console.log('Next (ask the user before pushing or deploying):');
console.log(`  git push origin main --follow-tags`);
console.log(`  # The tag publishes the images as :${tag}, :${next} and :sha-<commit>,`);
console.log(`  # and as :latest if it is the newest release. It also drafts the GitHub release:`);
console.log(`  # edit the notes and publish it`);
console.log(`  # Confirm ${tag} appears in Settings once you run the new image`);

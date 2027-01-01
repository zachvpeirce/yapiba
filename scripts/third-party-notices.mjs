/**
 * Writes THIRD_PARTY_NOTICES.md: the licences of what the app and its image carry. Run it with
 * `npm run notices` after a dependency changes; notices.spec.ts says when that is due.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const lock = read('package-lock.json').packages;

/** Development tools whose code is built into the app, with what they bring along. */
const BUNDLED = ['svelte', '@sveltejs/kit', '@sveltejs/adapter-node', 'tailwindcss'];

/** Where npm would find `name` for the package at `from`. */
function locate(name, from) {
	for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/node_modules/')))) {
		const key = (at ? at + '/' : '') + 'node_modules/' + name;
		if (lock[key]) return key;
		if (!at) return undefined;
	}
}

// Builds for one platform are left out: the list must not depend on the machine that wrote it.
const listed = (key) => key && !lock[key].os && !lock[key].cpu && existsSync(key);

const keys = new Set(Object.keys(lock).filter((key) => key && !lock[key].dev && listed(key)));
const queue = BUNDLED.map((name) => locate(name, '')).filter(listed);
const seen = new Set();
while (queue.length) {
	const key = queue.pop();
	if (seen.has(key)) continue;
	seen.add(key);
	keys.add(key);
	const next = Object.keys(lock[key].dependencies ?? {}).map((name) => locate(name, key));
	queue.push(...next.filter(listed));
}
// Its preload helper is in the built app. Its own licence file covers what it carries.
keys.add('node_modules/vite');

const packages = new Map();
for (const key of keys) {
	const json = read(join(key, 'package.json'));
	const licence =
		typeof json.license === 'string'
			? json.license
			: (json.license?.type ?? json.licenses?.map((l) => l.type).join(' OR ') ?? 'not stated');
	const author = typeof json.author === 'string' ? json.author : json.author?.name;
	const repository = typeof json.repository === 'string' ? json.repository : json.repository?.url;
	const text = readdirSync(key)
		.filter((file) => /^(licen[cs]e|copying|notice)/i.test(file))
		.sort()
		.map((file) => readFileSync(join(key, file), 'utf8').replace(/\r/g, '').trim())
		.join('\n\n');
	packages.set(`${json.name}@${json.version}`, {
		licence,
		author,
		source: repository?.replace(/^git\+/, '').replace(/\.git$/, ''),
		text
	});
}

const BORING_AVATARS = `MIT License

Copyright (c) 2021 boringdesigners

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

const names = [...packages.keys()].sort();
const out = [
	'# Third-party notices',
	'',
	'Yapiba is MIT licensed (`LICENSE`). The app, as built and as shipped in its container image,',
	'includes the work of others under their own licences, set out below. Written by',
	'`npm run notices`; do not edit by hand.',
	'',
	'## Source of the MPL-2.0 parts',
	'',
	'These are used unmodified. Their source is where they are published:',
	'',
	...names
		.filter((n) => packages.get(n).licence.includes('MPL'))
		.map((n) => `- ${n}: ${packages.get(n).source}`),
	'',
	'## Code adapted into this repository',
	'',
	'The faces drawn for contacts (`src/lib/avatar.ts`, `src/lib/Avatar.svelte`) are adapted from',
	'boring-avatars, https://github.com/boringdesigners/boring-avatars:',
	'',
	'````text',
	BORING_AVATARS,
	'````',
	'',
	'## Emoji data',
	'',
	'`emojibase-data` includes shortcodes from `iamcal/emoji-data` (MIT, Cal Henderson).',
	'',
	'## Packages',
	'',
	...names.map((n) => `- ${n} (${packages.get(n).licence})`),
	'',
	'## Licence texts'
];

// The same words are given once, under every package that uses them.
const byText = new Map();
const without = [];
for (const name of names) {
	const { text } = packages.get(name);
	if (!text) without.push(name);
	else byText.set(text, [...(byText.get(text) ?? []), name]);
}
for (const [text, users] of byText) {
	out.push('', `### ${users.join(', ')}`, '', '````text', text, '````');
}

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy of this
software and associated documentation files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.`;
const apache = [...byText.keys()].find(
	(t) => t.includes('Apache License') && t.includes('TERMS AND CONDITIONS FOR USE')
);

out.push('', '## Packages published without a licence file');
for (const name of without) {
	const { licence, author, source } = packages.get(name);
	const by = [author && `by ${author}`, source].filter(Boolean).join(', ');
	out.push('', `- ${name}: ${licence}${by ? `, ${by}` : ''}`);
}
out.push('', '### MIT License, for those above that declare it', '', '````text', MIT, '````');
if (apache) {
	out.push(
		'',
		'### Apache License 2.0, for those above that declare it',
		'',
		'````text',
		apache,
		'````'
	);
}

writeFileSync('THIRD_PARTY_NOTICES.md', out.join('\n') + '\n');
console.log(`${names.length} packages, ${without.length} without a licence file`);

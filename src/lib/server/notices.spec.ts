import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('THIRD_PARTY_NOTICES.md', () => {
	it('names every package the app depends on, at the version installed', () => {
		const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
		const notices = readFileSync('THIRD_PARTY_NOTICES.md', 'utf8');
		const missing = Object.entries(lock as Record<string, Record<string, unknown>>)
			.filter(([key, p]) => key && !p.dev && !p.os && !p.cpu && !p.optional && !p.peer)
			.map(([key, p]) => `${key.split('node_modules/').pop()}@${p.version}`)
			.filter((name) => !notices.includes(`- ${name} (`));
		expect(missing, 'run `npm run notices`').toEqual([]);
	});
});

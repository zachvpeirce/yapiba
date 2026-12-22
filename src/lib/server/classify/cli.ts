/** `npm run classify:build`, `classify:label` and `classify:compare`. */
import { mkdirSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { build, compare, label, senders } from './run.ts';
import { Problem } from './systemone.ts';

const say = (text: string) => process.stdout.write(`${text}\n`);

const nextKey = () =>
	new Promise<string>((done) => process.stdin.once('data', (data) => done(String(data))));

async function main() {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			final: { type: 'boolean' },
			limit: { type: 'string' },
			show: { type: 'boolean' }
		}
	});
	const dir = process.env.YAP_CLASSIFY_DIR ?? '.data/classifier';
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const [command] = positionals;
	if (command === 'build') return build(dir, say);
	if (command === 'senders') return senders(dir, { show: values.show }, say);
	if (command === 'compare') {
		const limit = values.limit === undefined ? undefined : Number(values.limit);
		if (limit !== undefined && !(Number.isInteger(limit) && limit > 0)) {
			throw new Problem('--limit takes a whole number.');
		}
		return compare(dir, { final: values.final, limit }, say);
	}
	if (command === 'label') {
		// It shows real messages, so only to a person at a terminal.
		if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Problem('Run this in a terminal.');
		process.stdin.setRawMode(true);
		process.stdin.setEncoding('utf8');
		try {
			await label(dir, {
				show: (text) => process.stdout.write(`\x1b[2J\x1b[H${text}\n`),
				key: nextKey
			});
		} finally {
			process.stdin.setRawMode(false);
		}
		return;
	}
	throw new Problem('Say build, label, compare or senders.');
}

main().then(
	// The database would otherwise keep the process open.
	() => process.exit(0),
	(error: unknown) => {
		// Other errors can quote data, so only their name is shown.
		const shown =
			error instanceof Problem
				? error.message
				: `${(error as Error).name ?? 'Error'} (details hidden)`;
		process.stderr.write(`Stopped: ${shown}\n`);
		process.exit(1);
	}
);

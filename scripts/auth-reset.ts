/**
 * `npm run auth:reset`: a new password for the owner, without email. Run it on the server, with
 * the app's own settings (DATABASE_URL or YAP_DATA_DIR). Without a database server, stop the app
 * first. The password is asked for, or read from standard input (email, then password, one per
 * line). It is never an argument, so it stays out of the shell's history.
 */
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { text } from 'node:stream/consumers';
import { audit } from '../src/lib/server/audit.ts';
import { openDb } from '../src/lib/server/db/index.ts';
import { dataDir, isRunning } from '../src/lib/server/live.ts';
import { ownerUserId, PASSWORD_LENGTH, resetPassword } from '../src/lib/server/owner.ts';
import { readSecretFiles } from '../src/lib/server/secrets.ts';
import { usesProvider } from '../src/lib/server/oidc.ts';

const WHY = {
	provider: 'A sign-in provider is set (OIDC_*), so there is no password. Unset it first.',
	which_account: 'Say which account: enter the email of the one that holds your data.',
	email_taken: 'Another account already has that email.',
	bad_password: `A password has ${PASSWORD_LENGTH.min} to ${PASSWORD_LENGTH.max} characters.`
};

class Stop extends Error {}

/** One answer from the terminal. A hidden one is not echoed. */
function ask(question: string, hidden = false) {
	let muted = false;
	const output = new Writable({
		write(chunk, _, done) {
			if (!muted) process.stdout.write(chunk);
			done();
		}
	});
	const terminal = createInterface({ input: process.stdin, output, terminal: true });
	return new Promise<string>((answer) => {
		terminal.question(question, (value) => {
			terminal.close();
			if (hidden) process.stdout.write('\n');
			answer(value);
		});
		muted = hidden;
	});
}

async function asked() {
	if (!process.stdin.isTTY) {
		const [email = '', password = ''] = (await text(process.stdin)).split(/\r?\n/);
		return { email, password };
	}
	const email = await ask('Email (leave empty to keep the one there is): ');
	const password = await ask('New password: ', true);
	if ((await ask('The same again: ', true)) !== password) throw new Stop('Those two differ.');
	return { email, password };
}

async function main() {
	readSecretFiles(process.env);
	const env = process.env;
	if (usesProvider(env)) throw new Stop(WHY.provider);
	// The same folder as `npm run dev` when nothing is set.
	const dir = dataDir(env, true);
	if (dir && !existsSync(dir))
		throw new Stop('No database there. Set DATABASE_URL or YAP_DATA_DIR as the app has it.');
	if (dir && isRunning(dir))
		throw new Stop('Yapiba is running on this database. Stop it, wait 20 seconds, and try again.');
	const want = await asked();
	const db = await openDb({ url: env.DATABASE_URL, dir });
	const result = await resetPassword(db, want);
	if (!result.ok) throw new Stop(WHY[result.reason]);
	const id = (await ownerUserId(db))!;
	await audit(db, {
		who: { kind: 'user', id, ownerId: id, role: 'owner' },
		action: 'owner.password_reset',
		result: 'ok'
	});
	console.log(`Password set for ${result.email}. Everyone is signed out.`);
}

main().then(
	// The database would otherwise keep the process open.
	() => process.exit(0),
	(error: unknown) => {
		// Other errors can quote data or a connection string, so only their name is shown.
		const shown =
			error instanceof Stop
				? error.message
				: `${(error as Error).name ?? 'Error'} (details hidden)`;
		console.error(`Stopped: ${shown}`);
		process.exit(1);
	}
);

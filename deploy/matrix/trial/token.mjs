// Signs in to the trial server and keeps the token in a file only you can read, for try.sh.
// Run it yourself. It prints neither the password nor the token.
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

const [file] = process.argv.slice(2);
if (!file) throw new Error('Say which file to write.');

let muted = false;
const output = new Writable({
	write(chunk, _encoding, done) {
		if (!muted) process.stderr.write(chunk);
		done();
	}
});
const reader = createInterface({ input: process.stdin, output, terminal: true });
const password = await new Promise((resolve) => {
	reader.question('Password for @owner on the trial server: ', resolve);
	muted = true;
});
reader.close();
process.stderr.write('\n');

const response = await fetch(
	`${process.env.MATRIX_TRIAL_URL ?? 'http://localhost:8008'}/_matrix/client/v3/login`,
	{
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			type: 'm.login.password',
			identifier: { type: 'm.id.user', user: 'owner' },
			password,
			initial_device_display_name: 'Yapiba trial'
		})
	}
);
if (!response.ok) throw new Error(`Sign-in failed: ${response.status}`);
writeFileSync(file, (await response.json()).access_token, { mode: 0o600 });

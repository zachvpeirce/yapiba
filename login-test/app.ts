/** Starts the production build (`node build`) on its own port and data folder. */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const OWNER = 'owner@example.com';

const freePort = () =>
	new Promise<number>((resolve) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const port = (s.address() as { port: number }).port;
			s.close(() => resolve(port));
		});
	});

// Every app started here, so none outlives the run even if a test dies half way.
const running = new Set<ChildProcess>();
process.on('exit', () => running.forEach((c) => c.kill('SIGKILL')));

export type App = { base: string; stop: () => Promise<void>; log: () => string };

/** `keep`: use this data folder and leave it, to start the same app again on the same data. */
export async function startApp(env: Record<string, string>, keep?: string): Promise<App> {
	const port = await freePort();
	const dir = keep ?? mkdtempSync(join(tmpdir(), 'yap-login-'));
	const base = `http://localhost:${port}`;
	let output = '';
	const child: ChildProcess = spawn('node', ['build'], {
		cwd: process.cwd(),
		env: {
			PATH: process.env.PATH ?? '',
			NODE_ENV: 'production',
			PORT: String(port),
			HOST: '127.0.0.1',
			ORIGIN: base,
			BETTER_AUTH_URL: base,
			BETTER_AUTH_SECRET: 'login-test-secret-login-test-secret-0123',
			OWNER_EMAIL: OWNER,
			YAP_DATA_DIR: dir,
			// A test that wants a password passes no provider settings.
			...env
		}
	});
	running.add(child);
	child.once('exit', () => running.delete(child));
	child.stdout?.on('data', (d) => (output += d));
	child.stderr?.on('data', (d) => (output += d));
	let up = false;
	for (let i = 0; i < 100 && !up; i++) {
		try {
			up = (await fetch(`${base}/healthz`)).status > 0;
		} catch {
			await new Promise((r) => setTimeout(r, 200));
		}
	}
	const app: App = {
		base,
		log: () => output,
		// Asks it to end, waits, and ends it by force after a few seconds: a test never leaves
		// one running. The data folder goes only once it has exited.
		stop: async () => {
			if (child.exitCode === null && child.signalCode === null) {
				const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
				child.kill('SIGTERM');
				const timer = setTimeout(() => child.kill('SIGKILL'), 4000);
				await exited;
				clearTimeout(timer);
			}
			if (!keep) rmSync(dir, { recursive: true, force: true });
		}
	};
	if (!up) {
		await app.stop();
		throw new Error(`the app did not start: ${output.slice(-500)}`);
	}
	return app;
}

/** A browser's cookies, and the one thing it does: follow sign-in redirects by hand. */
export class Browser {
	cookies = new Map<string, string>();
	/** The `error` the last sign-in came back to /login with, if any. */
	error: string | null = null;
	constructor(private base: string) {}

	private keep(response: Response) {
		for (const line of response.headers.getSetCookie()) {
			const [pair] = line.split(';');
			const at = pair.indexOf('=');
			const name = pair.slice(0, at);
			const value = pair.slice(at + 1);
			if (!value || /max-age=0/i.test(line)) this.cookies.delete(name);
			else this.cookies.set(name, value);
		}
	}

	async fetch(url: string, init: RequestInit = {}) {
		const headers = new Headers(init.headers);
		if (this.cookies.size) {
			headers.set('cookie', [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; '));
		}
		if (init.method && init.method !== 'GET' && !headers.has('origin'))
			headers.set('origin', this.base);
		const response = await fetch(url.startsWith('http') ? url : this.base + url, {
			...init,
			headers,
			redirect: 'manual'
		});
		this.keep(response);
		return response;
	}

	/** Sign in as whoever is at the provider's door. Returns where it ended up. */
	async signIn(provider = 'oidc') {
		const ask = () =>
			this.fetch('/api/auth/sign-in/social', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ provider, callbackURL: '/' })
			});
		let start = await ask();
		// Better Auth limits sign-in starts. Behind no proxy it cannot tell callers apart, so
		// the tests simply wait their turn, as a person would.
		for (let tries = 0; start.status === 429 && tries < 3; tries++) {
			const wait = Number(start.headers.get('x-retry-after') ?? 10);
			await new Promise((r) => setTimeout(r, (wait + 0.5) * 1000));
			start = await ask();
		}
		if (start.status !== 200) return { stage: 'start' as const, status: start.status };
		this.error = null;
		let next: string | null = ((await start.json()) as { url: string }).url;
		let last = start;
		for (let hops = 0; next && hops < 8; hops++) {
			last = await this.fetch(next);
			const location: string | null = last.headers.get('location');
			if (location) this.error ??= new URL(location, 'http://x').searchParams.get('error');
			next =
				last.status >= 300 && last.status < 400 && location ? new URL(location, next).href : null;
		}
		return { stage: 'done' as const, status: last.status, url: last.headers.get('location') };
	}

	/** The status of the owner-only page of data: 200 owner, 403 someone else, 401 nobody. */
	async ownerStatus() {
		return (await this.fetch('/api/agents')).status;
	}
}

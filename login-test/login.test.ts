import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFakeSetup, standin } from '../src/lib/server/beeper/standin.ts';
import { Browser, OWNER, startApp, type App } from './app.ts';
import { Standin, type Person } from './oidc-standin.ts';

const owner: Person = { sub: 'sub-owner', email: OWNER, emailVerified: true };
let idp: Standin;
let app: App;

const env = () => ({
	OIDC_ISSUER: idp.issuer,
	OIDC_CLIENT_ID: idp.clientId,
	OIDC_CLIENT_SECRET: idp.clientSecret
});

beforeAll(async () => {
	idp = new Standin();
	await idp.start();
	app = await startApp(env());
});
afterAll(async () => {
	await app?.stop();
	idp?.stop();
});

describe('signing in through a pretend provider', () => {
	it('shows a stranger the sign-in page only', async () => {
		const b = new Browser(app.base);
		expect((await b.fetch('/')).headers.get('location')).toBe('/login');
		expect((await b.fetch('/api/records', { method: 'POST' })).status).toBe(401);
		expect((await b.fetch('/healthz')).status).toBe(200);
		const info = (await (await b.fetch('/login/info')).json()) as {
			provider: string;
			name: string;
		};
		expect(info).toMatchObject({ provider: 'oidc', name: 'single sign-on' });
	});

	it('signs the owner in, and out again', async () => {
		idp.atTheDoor = owner;
		const b = new Browser(app.base);
		const result = await b.signIn();
		expect(result).toMatchObject({ stage: 'done', status: 200 });
		expect(await b.ownerStatus()).toBe(200);
		expect((await b.fetch('/')).status).toBe(200);

		await b.fetch('/api/auth/sign-out', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}'
		});
		expect(await b.ownerStatus()).toBe(401);
	});

	it('gives someone who was not invited no session at all', async () => {
		idp.atTheDoor = { sub: 'sub-guest', email: 'guest@example.com', emailVerified: true };
		const b = new Browser(app.base);
		await b.signIn();
		expect(b.cookies.has('better-auth.session_token')).toBe(false);
		expect(await b.ownerStatus()).toBe(401);
		expect(b.error?.toLowerCase()).toBe('not_invited');
	});

	it("does not make a second account with the owner's email the owner", async () => {
		idp.atTheDoor = { sub: 'sub-impostor', email: OWNER, emailVerified: true };
		const b = new Browser(app.base);
		const result = await b.signIn();
		expect(result).toMatchObject({ stage: 'done' });
		expect(await b.ownerStatus()).not.toBe(200);
	});

	it('refuses a request from another website, even with a good session', async () => {
		idp.atTheDoor = owner;
		const b = new Browser(app.base);
		await b.signIn();
		const response = await b.fetch('/api/agents', {
			method: 'POST',
			headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
			body: JSON.stringify({ name: 'x', scopes: [] })
		});
		expect(response.status).toBe(403);
	});
});

describe('with no login settings', () => {
	it('stays closed in production, even to this computer', async () => {
		const a = await startApp({ BETTER_AUTH_SECRET: '', BETTER_AUTH_URL: '' });
		try {
			const b = new Browser(a.base);
			expect((await b.fetch('/')).status).toBe(503);
			expect((await b.fetch('/api/agents')).status).toBe(503);
			expect((await b.fetch('/healthz')).status).toBe(503);
		} finally {
			await a.stop();
		}
	});
});

describe('signing out everywhere', () => {
	it('ends every sign-in, and only for someone signed in here', async () => {
		const a = await startApp(env());
		try {
			idp.atTheDoor = owner;
			const phone = new Browser(a.base);
			const laptop = new Browser(a.base);
			await phone.signIn();
			await laptop.signIn();
			const revoke = (b: Browser, origin = a.base) =>
				b.fetch('/api/auth/revoke-sessions', {
					method: 'POST',
					headers: { 'content-type': 'application/json', origin },
					body: '{}'
				});

			expect((await revoke(new Browser(a.base))).status).toBe(401);
			expect((await revoke(laptop, 'https://evil.example')).status).toBe(403);
			expect(await phone.ownerStatus()).toBe(200);

			expect((await revoke(laptop)).status).toBe(200);
			expect(await phone.ownerStatus()).toBe(401);
			expect(await laptop.ownerStatus()).toBe(401);
		} finally {
			await a.stop();
		}
	});
});

describe('the first sign-in through a provider', () => {
	it('goes to the setup wizard once, and home after that', async () => {
		const a = await startApp(env());
		try {
			idp.atTheDoor = owner;
			// What `signIn()` in src/lib/signin.ts sends.
			const landing = async () => {
				const b = new Browser(a.base);
				const started = await b.fetch('/api/auth/sign-in/social', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ provider: 'oidc', callbackURL: '/', newUserCallbackURL: '/setup' })
				});
				const { url } = (await started.json()) as { url: string };
				const back = (await b.fetch(url)).headers.get('location')!;
				return (await b.fetch(new URL(back, url).href)).headers.get('location');
			};
			expect(await landing()).toBe('/setup');
			expect(await landing()).toBe('/');
		} finally {
			await a.stop();
		}
	});
});

describe('signing in with a password', () => {
	const who = { name: 'Me', email: OWNER, password: 'a long practice password' };
	const post = (b: Browser, path: string, body: object) =>
		b.fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});

	it('makes the owner with the code from the log, then signs in with the password', async () => {
		const a = await startApp({ OWNER_EMAIL: '' });
		try {
			const b = new Browser(a.base);
			expect(await (await b.fetch('/login/info')).json()).toMatchObject({ password: true });
			expect(await (await b.fetch('/login/setup')).json()).toEqual({ needed: true, fresh: false });
			const code = /Setup code for the sign-in page: (\S+)/.exec(a.log())![1];
			expect((await post(b, '/login/setup', { ...who, code: 'guess' })).status).toBe(403);
			const short = { ...who, code, password: 'short' };
			expect((await post(b, '/login/setup', short)).status).toBe(400);
			// No account can be made through Better Auth itself.
			expect((await post(b, '/api/auth/sign-up/email', who)).status).toBe(400);

			expect((await post(b, '/login/setup', { ...who, code })).status).toBe(200);
			expect(await (await b.fetch('/login/setup')).json()).toEqual({ needed: false, fresh: false });
			const second = { ...who, email: 'second@example.com', code };
			expect((await post(b, '/login/setup', second)).status).toBe(409);

			const wrong = { email: OWNER, password: 'not the practice password' };
			expect((await post(b, '/api/auth/sign-in/email', wrong)).status).toBe(401);
			expect(await b.ownerStatus()).toBe(401);
			expect((await post(b, '/api/auth/sign-in/email', who)).status).toBe(200);
			expect(await b.ownerStatus()).toBe(200);
			await post(b, '/api/auth/sign-out', {});
			expect(await b.ownerStatus()).toBe(401);
		} finally {
			await a.stop();
		}
	});

	it('takes a bootstrap password on the first visit, with no setup code', async () => {
		const a = await startApp({ OWNER_BOOTSTRAP_PASSWORD: who.password });
		try {
			const b = new Browser(a.base);
			const first = await (await b.fetch('/login/setup')).json();
			expect(first).toEqual({ needed: false, fresh: true });
			const second = await (await b.fetch('/login/setup')).json();
			expect(second).toEqual({ needed: false, fresh: false });
			expect((await post(b, '/api/auth/sign-in/email', who)).status).toBe(200);
			expect(await b.ownerStatus()).toBe(200);
			expect(a.log()).not.toContain(who.password);
			expect(a.log()).not.toContain('Setup code');
		} finally {
			await a.stop();
		}
	});

	it('resets the password from the command line, only while the app is stopped', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'yap-login-reset-'));
		const reset = (password: string) =>
			spawnSync('node', ['--experimental-strip-types', 'scripts/auth-reset.ts'], {
				env: { PATH: process.env.PATH, YAP_DATA_DIR: dir },
				input: `\n${password}\n`,
				encoding: 'utf8'
			});
		const next = 'a second practice password';
		try {
			const a = await startApp({}, dir);
			const b = new Browser(a.base);
			await b.fetch('/login/setup');
			const code = /Setup code for the sign-in page: (\S+)/.exec(a.log())![1];
			await post(b, '/login/setup', { ...who, code });
			expect((await post(b, '/api/auth/sign-in/email', who)).status).toBe(200);
			const running = reset(next);
			expect(running.status).toBe(1);
			expect(running.stderr).toContain('is running');
			await a.stop();

			const done = reset(next);
			expect(done.stderr).toBe('');
			expect(done.stdout).toContain(`Password set for ${OWNER}`);
			expect(done.stdout + done.stderr).not.toContain(next);

			const again = await startApp({}, dir);
			try {
				const c = new Browser(again.base);
				c.cookies = b.cookies;
				expect(await c.ownerStatus()).toBe(401);
				expect((await post(c, '/api/auth/sign-in/email', who)).status).toBe(401);
				const now = { email: OWNER, password: next };
				expect((await post(c, '/api/auth/sign-in/email', now)).status).toBe(200);
				expect(await c.ownerStatus()).toBe(200);
			} finally {
				await again.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('stops a patient guesser at the password and the setup code', async () => {
		const a = await startApp({ ADDRESS_HEADER: 'x-forwarded-for', XFF_DEPTH: '1' });
		try {
			const b = new Browser(a.base);
			const guess = (ip: string, path: string) =>
				b.fetch(path, {
					method: 'POST',
					headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
					body: JSON.stringify({ ...who, code: 'guess' })
				});
			for (const [ip, path] of [
				['203.0.113.1', '/api/auth/sign-in/email'],
				['203.0.113.2', '/login/setup']
			]) {
				for (let i = 0; i < 20; i++) await guess(ip, path);
				const refused = await guess(ip, path);
				expect(refused.status).toBe(429);
				// Ours, not Better Auth's ten seconds.
				expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(60);
			}
		} finally {
			await a.stop();
		}
	});

	it('offers no password, and no first run, when a provider is set', async () => {
		const b = new Browser(app.base);
		expect(await (await b.fetch('/login/setup')).json()).toEqual({ needed: false, fresh: false });
		expect((await post(b, '/login/setup', { ...who, code: 'x' })).status).toBe(409);
		expect((await post(b, '/api/auth/sign-in/email', who)).status).toBe(400);
	});
});

describe('who the owner is', () => {
	it('is not the owner email when the provider says it is unverified', async () => {
		const a = await startApp(env());
		try {
			idp.atTheDoor = { ...owner, sub: 'sub-unverified', emailVerified: false };
			const b = new Browser(a.base);
			await b.signIn();
			expect(await b.ownerStatus()).not.toBe(200);
		} finally {
			await a.stop();
		}
	});
	it('is the account named by OWNER_SUB, even when the email is unverified', async () => {
		const a = await startApp({ ...env(), OWNER_SUB: 'sub-pinned' });
		try {
			idp.atTheDoor = { sub: 'sub-pinned', email: 'any@example.com', emailVerified: false };
			const b = new Browser(a.base);
			await b.signIn();
			expect(await b.ownerStatus()).toBe(200);

			// Another account with the owner email is not the owner.
			idp.atTheDoor = { sub: 'sub-copy', email: OWNER, emailVerified: true };
			const c = new Browser(a.base);
			await c.signIn();
			expect(await c.ownerStatus()).not.toBe(200);
		} finally {
			await a.stop();
		}
	});
	it('gives a session nothing once it is no longer the owner, without going in circles', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'yap-login-former-'));
		try {
			idp.atTheDoor = owner;
			const first = await startApp(env(), dir);
			const b = new Browser(first.base);
			await b.signIn();
			expect(await b.ownerStatus()).toBe(200);
			await first.stop();

			const later = await startApp({ ...env(), OWNER_SUB: 'sub-someone-else' }, dir);
			try {
				const c = new Browser(later.base);
				c.cookies = b.cookies;
				expect(await c.ownerStatus()).toBe(401);
				expect((await c.fetch('/')).headers.get('location')).toBe('/login');
				expect((await c.fetch('/login')).status).toBe(200);
			} finally {
				await later.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('the owner, on the production build', () => {
	it('is not the owner email from a different account once the owner exists', async () => {
		const a = await startApp(env());
		try {
			idp.atTheDoor = owner;
			const first = new Browser(a.base);
			await first.signIn();
			expect(await first.ownerStatus()).toBe(200);
			idp.atTheDoor = { sub: 'sub-twin', email: OWNER, emailVerified: true };
			const twin = new Browser(a.base);
			await twin.signIn();
			expect(await twin.ownerStatus()).not.toBe(200);
			expect(await first.ownerStatus()).toBe(200);
		} finally {
			await a.stop();
		}
	});
	it('is nobody when OWNER_SUB names someone else, whatever the email', async () => {
		const a = await startApp({ ...env(), OWNER_SUB: 'sub-someone-else' });
		try {
			idp.atTheDoor = owner;
			const b = new Browser(a.base);
			await b.signIn();
			expect(await b.ownerStatus()).not.toBe(200);
		} finally {
			await a.stop();
		}
	});
	it('stays the owner after a restart, on the same data (a row made before this change)', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'yap-login-keep-'));
		try {
			idp.atTheDoor = owner;
			const first = await startApp(env(), dir);
			const b = new Browser(first.base);
			await b.signIn();
			expect(await b.ownerStatus()).toBe(200);
			await first.stop();

			const again = await startApp(env(), dir);
			try {
				const c = new Browser(again.base);
				await c.signIn();
				expect(await c.ownerStatus()).toBe(200);
			} finally {
				await again.stop();
			}

			// A row whose provider said "unverified" is not the owner by email, and OWNER_SUB is the way back.
			idp.atTheDoor = { ...owner, emailVerified: false };
			const sub = await startApp({ ...env(), OWNER_SUB: owner.sub }, dir);
			try {
				const d = new Browser(sub.base);
				await d.signIn();
				expect(await d.ownerStatus()).toBe(200);
			} finally {
				await sub.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('a refused sign-in leaves nothing behind', () => {
	it('does not stop the real owner when an unverified account with the owner email came first', async () => {
		const a = await startApp(env());
		try {
			idp.atTheDoor = { sub: 'sub-squat', email: OWNER, emailVerified: false };
			const squatter = new Browser(a.base);
			await squatter.signIn();
			expect(await squatter.ownerStatus()).toBe(401);
			expect(squatter.error?.toLowerCase()).toBe('email_not_verified');
			expect(a.log()).toContain('OWNER_SUB=sub-squat');

			idp.atTheDoor = owner;
			const real = new Browser(a.base);
			await real.signIn();
			expect(await real.ownerStatus()).toBe(200);
		} finally {
			await a.stop();
		}
	});
	it('lets the account OWNER_SUB names in, though another account with that email came first', async () => {
		// The first account has no OWNER_SUB, so its row is made in an app without one.
		const dir = mkdtempSync(join(tmpdir(), 'yap-login-squat-'));
		try {
			const before = await startApp(env(), dir);
			idp.atTheDoor = { sub: 'sub-squat', email: OWNER, emailVerified: true };
			// The first account with the verified owner email gets a row (and a session).
			await new Browser(before.base).signIn();
			await before.stop();

			const after = await startApp({ ...env(), OWNER_SUB: owner.sub }, dir);
			try {
				idp.atTheDoor = owner;
				const real = new Browser(after.base);
				await real.signIn();
				expect(await real.ownerStatus()).toBe(200);
				idp.atTheDoor = { sub: 'sub-squat', email: OWNER, emailVerified: true };
				const squatter = new Browser(after.base);
				await squatter.signIn();
				expect(await squatter.ownerStatus()).not.toBe(200);
			} finally {
				await after.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('when the provider is down', () => {
	it('starts, says so, and signs in once the provider is back, without a restart', async () => {
		idp.down = true;
		const late = await startApp(env());
		try {
			// The first answer never waits for the provider; the next one knows.
			expect((await fetch(`${late.base}/healthz`)).status).toBe(200);
			await new Promise((r) => setTimeout(r, 500));
			const health = await fetch(`${late.base}/healthz`);
			expect(health.status).toBe(200);
			expect(await health.text()).toContain('does not answer');
			idp.atTheDoor = owner;
			const first = await new Browser(late.base).signIn();
			expect(first.stage === 'start' || first.status >= 400).toBe(true);

			idp.down = false;
			const b = new Browser(late.base);
			expect(await b.signIn()).toMatchObject({ stage: 'done', status: 200 });
			expect(await b.ownerStatus()).toBe(200);
		} finally {
			await late.stop();
		}
	});
});

describe('what every answer carries', () => {
	it('sends security headers, a page policy with a nonce, and no-store on data', async () => {
		const b = new Browser(app.base);
		const page = await b.fetch('/login');
		expect(page.headers.get('x-content-type-options')).toBe('nosniff');
		expect(page.headers.get('x-frame-options')).toBe('DENY');
		// Not no-referrer: a plain form post to this site would then carry "Origin: null" and be refused.
		expect(page.headers.get('referrer-policy')).toBe('same-origin');
		const csp = page.headers.get('content-security-policy') ?? '';
		expect(csp).toContain("frame-ancestors 'none'");
		expect(csp).toContain("object-src 'none'");
		expect(csp).toMatch(/script-src 'self' 'nonce-[\w+/=-]+'/);
		expect(csp).not.toContain("'unsafe-eval'");
		// The one inline script carries the nonce, so the policy lets it run.
		const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
		expect(await page.text()).toContain(`nonce="${nonce}"`);
		expect(page.headers.get('strict-transport-security')).toBeNull(); // http here

		const data = await b.fetch('/api/records', { method: 'POST' });
		expect(data.headers.get('cache-control')).toBe('no-store');
		expect((await b.fetch('/')).headers.get('x-content-type-options')).toBe('nosniff');
	});
});

describe('limits and addresses', () => {
	const asc = (ip: string) => ({ 'x-forwarded-for': ip });
	it('counts sign-in starts per caller address, and ignores an address the caller writes itself', async () => {
		const a = await startApp({ ...env(), ADDRESS_HEADER: 'x-forwarded-for', XFF_DEPTH: '1' });
		try {
			const start = (ip: string, spoof?: string) =>
				new Browser(a.base).fetch('/api/auth/sign-in/social', {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						...asc(ip),
						...(spoof ? { 'x-yap-client-ip': spoof } : {})
					},
					body: JSON.stringify({ provider: 'oidc', callbackURL: '/' })
				});
			const first: number[] = [];
			for (let i = 0; i < 5; i++)
				first.push((await start('203.0.113.7', `198.51.100.${i}`)).status);
			expect(first.slice(0, 3)).toEqual([200, 200, 200]);
			expect(first.slice(3)).toEqual([429, 429]);
			// Someone else is not held up by that.
			expect((await start('203.0.113.8')).status).toBe(200);
		} finally {
			await a.stop();
		}
	});

	it('does not let one agent with a revoked token shut out a good one on the same address', async () => {
		idp.atTheDoor = owner;
		const b = new Browser(app.base);
		await b.signIn();
		const made = await b.fetch('/api/agents', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name: 'good', scopes: ['people:read'] })
		});
		const { id } = await made.json();
		const issued = await b.fetch(`/api/agents/${id}/tokens`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ days: 1 })
		});
		const { token } = await issued.json();
		const call = (bearer: string) =>
			new Browser(app.base).fetch('/mcp', {
				method: 'POST',
				headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
				body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
			});
		const bad: number[] = [];
		for (let i = 0; i < 14; i++) {
			bad.push((await call(`cm_revoked${i}`)).status);
			// The good agent, between every wrong try, is never counted and never refused.
			expect((await call(token)).status).not.toBe(429);
		}
		expect(bad.slice(0, 10).every((s) => s === 401)).toBe(true);
		expect(bad.at(-1)).toBe(429);
	});

	it('stops guessing agent tokens, and says when to come back', async () => {
		const a = await startApp(env());
		try {
			const b = new Browser(a.base);
			const statuses: number[] = [];
			let last: Response | undefined;
			for (let i = 0; i < 13; i++) {
				last = await b.fetch('/mcp', {
					method: 'POST',
					headers: { authorization: `Bearer cm_wrong${i}`, 'content-type': 'application/json' },
					body: '{}'
				});
				statuses.push(last.status);
			}
			expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
			expect(statuses.at(-1)).toBe(429);
			expect(Number(last!.headers.get('retry-after'))).toBeGreaterThan(0);
		} finally {
			await a.stop();
		}
	});

	it('stays closed when the login secret is weak, and says why once in the log', async () => {
		const a = await startApp({ ...env(), BETTER_AUTH_SECRET: 'short' });
		try {
			const b = new Browser(a.base);
			expect((await b.fetch('/')).status).toBe(503);
			await b.fetch('/');
			const said = a.log().match(/Yapiba is closed: BETTER_AUTH_SECRET is shorter/g);
			expect(said).toHaveLength(1);
			expect(a.log()).not.toContain('short\n');
		} finally {
			await a.stop();
		}
	});

	it('stays closed when the address is plain http and not this computer', async () => {
		const a = await startApp({ ...env(), BETTER_AUTH_URL: 'http://yap.example' });
		try {
			expect((await new Browser(a.base).fetch('/')).status).toBe(503);
		} finally {
			await a.stop();
		}
	});
});

describe('Google Contacts in Settings', () => {
	const connect = (b: Browser) =>
		b.fetch('/settings/contacts?/connect', {
			method: 'POST',
			// As a browser sends a plain form.
			headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html' },
			body: ''
		});

	it('connects from Settings for the owner only, and the old address leads there', async () => {
		const a = await startApp({
			...env(),
			GOOGLE_CLIENT_ID: 'test-client',
			GOOGLE_CLIENT_SECRET: 'test-secret',
			YAP_LIVE: '1'
		});
		try {
			idp.atTheDoor = owner;
			const b = new Browser(a.base);
			await b.signIn();
			// The app draws in the browser, so the redirect is in the page's data.
			const old = await b.fetch('/people/google/__data.json');
			expect(await old.json()).toMatchObject({
				type: 'redirect',
				location: expect.stringMatching(/\/settings\/contacts$/)
			});
			// Only where it would go is checked: Google itself is never asked.
			const started = await connect(b);
			expect(started.status).toBe(303);
			const to = new URL(started.headers.get('location') ?? 'http://none');
			expect(to.hostname).toBe('accounts.google.com');
			expect(to.searchParams.get('redirect_uri')).toBe(`${a.base}/api/google/callback`);

			idp.atTheDoor = { sub: 'sub-friend', email: 'friend@example.com', emailVerified: true };
			const friend = new Browser(a.base);
			await friend.signIn();
			expect((await connect(friend)).headers.get('location')).toBe('/login');
			const theirs = await (await friend.fetch('/settings/contacts/__data.json')).text();
			expect(theirs).not.toContain('redirectUri');
		} finally {
			await a.stop();
		}
	});
});

describe('first-run owner claim and owner-only Beeper setup on the production build', () => {
	it('offers a one-time confirm screen on first unverified owner sign-in, pins sub in DB, and refuses a second claim', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'yap-claim-'));
		try {
			const a = await startApp(env(), dir);
			try {
				// 1. First sign-in with unverified OWNER_EMAIL is refused but issues a claim cookie.
				idp.atTheDoor = { sub: 'sub-unverified-owner', email: OWNER, emailVerified: false };
				const b = new Browser(a.base);
				await b.signIn();
				expect(await b.ownerStatus()).toBe(401);
				expect(b.error?.toLowerCase()).toBe('email_not_verified');

				const claimInfo = (await (await b.fetch('/login/claim')).json()) as {
					claim: { email: string; sub: string; providerName: string } | null;
				};
				expect(claimInfo.claim).toMatchObject({
					email: OWNER,
					sub: 'sub-unverified-owner',
					providerName: 'single sign-on'
				});

				// 2. Confirm stores the account id in DB and clears the pending claim.
				const confirmed = await b.fetch('/login/claim', { method: 'POST' });
				expect(confirmed.status).toBe(200);
				expect((await confirmed.json()).ok).toBe(true);

				// 3. Re-signing in with that same unverified account now succeeds as owner!
				await b.signIn();
				expect(await b.ownerStatus()).toBe(200);

				// 4. Owner can reach /api/beeper/setup; anyone else gets 401.
				expect((await b.fetch('/api/beeper/setup')).status).toBe(200);
				expect((await new Browser(a.base).fetch('/api/beeper/setup')).status).toBe(401);
				expect((await b.fetch('/settings/channels/source')).status).toBe(200);
				// Not under /api, so someone signed out is sent to sign in.
				expect((await new Browser(a.base).fetch('/settings/channels/source')).status).toBe(303);

				idp.atTheDoor = { sub: 'sub-friend', email: 'friend@example.com', emailVerified: true };
				const friend = new Browser(a.base);
				await friend.signIn();
				expect((await friend.fetch('/api/beeper/setup')).status).toBe(401);
				expect((await friend.fetch('/settings/channels/source')).status).not.toBe(200);

				// 5. A second unverified account with OWNER_EMAIL is refused and gets NO claim.
				idp.atTheDoor = { sub: 'sub-second-unverified', email: OWNER, emailVerified: false };
				const second = new Browser(a.base);
				await second.signIn();
				expect(await second.ownerStatus()).toBe(401);
				const secondClaim = (await (await second.fetch('/login/claim')).json()) as {
					claim: unknown;
				};
				expect(secondClaim.claim).toBeNull();
			} finally {
				await a.stop();
			}

			// 6. Claimed owner survives a restart without OWNER_SUB set!
			const again = await startApp(env(), dir);
			try {
				idp.atTheDoor = { sub: 'sub-unverified-owner', email: OWNER, emailVerified: false };
				const c = new Browser(again.base);
				await c.signIn();
				expect(await c.ownerStatus()).toBe(200);
			} finally {
				await again.stop();
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('drives the full /api/beeper/setup flow against a fake Beeper server without leaking the token', async () => {
		const secretToken = 'fake-super-secret-beeper-access-token-do-not-leak';
		const setup = createFakeSetup({
			state: 'needs_login',
			validCode: '424242',
			issuedToken: secretToken,
			requireVerification: true
		});
		const fake = standin({
			accounts: [
				{ accountID: 'beeper', network: 'Beeper', status: 'connected' },
				{ accountID: 'wa', network: 'WhatsApp', status: 'connected' },
				{ accountID: 'zu', network: 'Zulip', status: 'connected' }
			],
			chats: [],
			messages: {}
		});
		const server = fake.serve(0, '', undefined, setup);
		await once(server, 'listening');
		const beeperPort = (server.address() as AddressInfo).port;
		const a = await startApp({
			...env(),
			BEEPER_PORT: String(beeperPort),
			YAP_ENCRYPTION_KEY: 'fake-prod-encryption-key-0123456789'
		});
		const seenResponses: string[] = [];
		const postSetup = async (b: Browser, payload: Record<string, unknown>) => {
			const res = await b.fetch('/api/beeper/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const text = await res.text();
			seenResponses.push(text);
			return { status: res.status, body: JSON.parse(text) as Record<string, unknown> };
		};
		try {
			idp.atTheDoor = owner;
			const b = new Browser(a.base);
			await b.signIn();

			// Initial state: needs_login
			const s0 = await (await b.fetch('/api/beeper/setup')).text();
			seenResponses.push(s0);
			expect(JSON.parse(s0)).toMatchObject({ phase: 'needs_login', tokenSource: 'none' });

			// Send email code -> awaiting_code
			const s1 = await postSetup(b, { action: 'sendCode', email: 'owner@example.com' });
			expect(s1.status).toBe(200);
			expect(s1.body).toMatchObject({ phase: 'awaiting_code' });

			// Wrong code -> 400 wrong_code
			const wrong = await postSetup(b, { action: 'verifyCode', code: '999999' });
			expect(wrong.status).toBe(400);
			expect(wrong.body).toMatchObject({ error: 'wrong_code' });

			// Expired code -> 410 expired_code
			const expired = await postSetup(b, { action: 'verifyCode', code: '000000' });
			expect(expired.status).toBe(410);
			expect(expired.body).toMatchObject({ error: 'expired_code' });

			// Valid code -> needs_verification, token stored encrypted in DB, send off by default
			const s2 = await postSetup(b, { action: 'verifyCode', code: '424242' });
			expect(s2.status).toBe(200);
			expect(s2.body).toMatchObject({
				phase: 'needs_verification',
				tokenSource: 'db',
				sendEnabled: false,
				canToggleSend: true
			});

			// Start verification, remote accepts, SAS emojis shown, confirm -> ready with connected accounts
			const s3 = await postSetup(b, { action: 'startVerification' });
			expect(s3.status).toBe(200);
			const verId = ((s3.body.verifications as { id: string }[]) ?? [])[0].id;
			setup.remoteAccept(verId);
			const s4 = await postSetup(b, { action: 'startSas', id: verId });
			expect(s4.status).toBe(200);
			expect(((s4.body.verifications as { emojis?: unknown[] }[]) ?? [])[0].emojis).toHaveLength(7);

			const s5 = await postSetup(b, { action: 'confirmSas', id: verId });
			expect(s5.status).toBe(200);
			expect(s5.body).toMatchObject({
				phase: 'ready',
				tokenSource: 'db',
				sendEnabled: false
			});
			expect((s5.body.accounts as { channel: string }[]).map((x) => x.channel)).toEqual([
				'WhatsApp',
				'Zulip'
			]);

			// Toggle sending on and back off
			const sendOn = await postSetup(b, { action: 'setSending', enabled: true });
			expect(sendOn.status).toBe(200);
			expect(sendOn.body.sendEnabled).toBe(true);
			const sendOff = await postSetup(b, { action: 'setSending', enabled: false });
			expect(sendOff.status).toBe(200);
			expect(sendOff.body.sendEnabled).toBe(false);

			// Token MUST NEVER appear in any API response or server log!
			for (const body of seenResponses) expect(body).not.toContain(secretToken);
			expect(a.log()).not.toContain(secretToken);
		} finally {
			await a.stop();
			server.closeAllConnections();
			server.close();
		}
	});
});

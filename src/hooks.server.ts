import { building, dev } from '$app/env';
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle, ServerInit } from '@sveltejs/kit/hooks';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { limiter, LIMITS, tooMany } from '#lib/server/limits.ts';
import { withSecurityHeaders } from '#lib/server/headers.ts';
import { checkToken } from '#lib/server/agents.ts';
import { checkOAuthToken, challengeHeader, originOf, ACCESS_START } from '#lib/server/oauth.ts';
import { nextAfterSignIn } from '#lib/next.ts';
import { OWNER_CLAIM_COOKIE, OWNER_CLAIM_TTL_MS, roleOf } from '#lib/server/owner.ts';
import { audit } from '#lib/server/audit.ts';
import type { Principal } from '#lib/server/access.ts';
import { closedReason, crossSite, decide, loginMode, principalOf } from '#lib/server/access.ts';
import { getAuth } from '#lib/server/auth.ts';
import { startAutomations, stopAutomations } from '#lib/server/automations/scheduler.ts';
import { startIngest, stopIngest } from '#lib/server/beeper/connection.ts';
import { getDb } from '#lib/server/db/index.ts';
import { DEMO_USER, demoAnswer, isDemo, startDemo } from '#lib/server/demo.ts';
import { allowTokenForms } from '#lib/server/formOrigin.ts';
import { endFeed } from '#lib/server/feed.ts';
import { startTimer } from '#lib/server/google/connection.ts';
import { startReminders } from '#lib/server/reminders.ts';
import { startSchedule, stopSchedule } from '#lib/server/schedule.ts';
import { ensureUser } from '#lib/server/records.ts';
import { dataDir, enforceLive, markRunning } from '#lib/server/live.ts';
import { readSecretFiles } from '#lib/server/secrets.ts';
import { runAsLeader } from '#lib/server/singleton.ts';
import { getBuildInfo } from '#lib/server/version.ts';
import { formatBuildLabel } from '#lib/version.ts';

const LOCAL = { id: 'local-owner', name: 'Local owner', email: 'owner@localhost' };

export const init: ServerInit = () => {
	readSecretFiles(process.env);
	if (building) return;
	allowTokenForms();
	console.info(`Yapiba ${formatBuildLabel(getBuildInfo(dev))}`);
	// YAP_DEMO=1: practice data only, so no lock and no timers (server/demo.ts).
	if (startDemo(process.env)) return stopOnSignal(async () => {});
	// With YAP_ORIGIN set, a copy elsewhere with real Beeper or Google settings does not start unasked.
	enforceLive(process.env);
	// So `auth:reset` can tell that the in-process database is in use.
	const dir = dataDir(process.env, dev);
	if (dir) {
		void getDb(dev).then(
			() => markRunning(dir),
			() => {} // Said by whoever needs the database next.
		);
	}
	// Only the copy holding the database lock may ingest, listen and send (server/singleton.ts).
	const letGo = runAsLeader(() => {
		startTimer(() => getDb(dev), dev);
		startIngest(() => getDb(dev), dev);
		startSchedule(() => getDb(dev));
		startReminders(() => getDb(dev));
		startAutomations(() => getDb(dev));
	});
	stopOnSignal(letGo);
};

/** The connection to Beeper and the open screens would otherwise keep a stopping server up. */
function stopOnSignal(letGo: () => Promise<void>) {
	const held = globalThis as { yapStopping?: boolean };
	if (held.yapStopping) return;
	held.yapStopping = true;
	for (const signal of ['SIGTERM', 'SIGINT'] as const) {
		process.once(signal, () => {
			stopIngest();
			endFeed();
			// Nothing else was waiting for it: let it end the process as it would have.
			if (!process.listenerCount(signal)) process.kill(process.pid, signal);
		});
	}
	// adapter-node emits this once its requests are finished, then waits for the process to end by
	// itself. Timers and database connections would keep it up until the platform kills it, which
	// with one copy is downtime on every deploy. Let go of the lock and end it.
	process.once('sveltekit:shutdown', () => {
		// A scheduled message that is being sent is finished first; a tap's send was already waited
		// for, because its request is open until the send is done.
		void Promise.all([stopSchedule(), stopAutomations()])
			.then(letGo)
			.catch(() => {})
			.finally(() => process.exit(0));
	});
}

export const handle: Handle = async (input) =>
	withSecurityHeaders(await decided(input), input.event.url.pathname, process.env);

/** The caller's address as the server sees it: adapter-node's ADDRESS_HEADER and XFF_DEPTH decide how. */
function clientIp(event: RequestEvent) {
	try {
		return event.getClientAddress();
	} catch {
		return 'unknown';
	}
}

let explained = false;
/** Says once, in the log, why the app is closed. Never the value of a setting. */
function explainClosed() {
	if (explained) return;
	explained = true;
	const why = closedReason(process.env);
	if (why) console.error(`Yapiba is closed: ${why}.`);
}

const decided: Handle = async ({ event, resolve }) => {
	const early = !building && isDemo() ? demoAnswer(event.request.method, event.url) : undefined;
	if (early) return early;
	// The health checks have no session, and decide for themselves what is wrong.
	if (building || ['/healthz', '/readyz'].includes(event.url.pathname)) return resolve(event);
	const ip = clientIp(event);
	const { pathname: here } = event.url;
	if (!here.startsWith('/_app/')) {
		const floor = limiter.hit(`ip:${ip}`, LIMITS.perAddress.max, LIMITS.perAddress.windowMs);
		if (!floor.ok) return tooMany(floor.retryAfter);
	}
	event.locals.user = null;
	event.locals.principal = null;

	// Every POST that can try a password or a code. Signing out, here or everywhere, is never held up.
	const tries =
		event.request.method === 'POST' &&
		(here.startsWith('/login/') ||
			(here.startsWith('/api/auth/') &&
				!['/api/auth/sign-out', '/api/auth/revoke-sessions'].includes(here)));
	if (tries) {
		const used = limiter.hit(`signin:${ip}`, LIMITS.signIn.max, LIMITS.signIn.windowMs);
		if (!used.ok) return tooMany(used.retryAfter);
	}

	// Codes and registrations come from programs, not people: counted apart from sign-in.
	if (event.request.method === 'POST' && (here === '/token' || here === '/register')) {
		const cap = here === '/token' ? LIMITS.oauthToken : LIMITS.oauthRegister;
		const used = limiter.hit(`oauth:${here}:${ip}`, cap.max, cap.windowMs);
		if (!used.ok) return tooMany(used.retryAfter);
	}

	// Every visitor to a demo is its one practice owner.
	if (isDemo()) {
		await ensureUser(await getDb(dev), DEMO_USER);
		event.locals.user = { ...DEMO_USER, role: 'owner', local: true };
		event.locals.principal = principalOf(event.locals.user);
		return gate(event) ?? resolve(event);
	}
	const mode = loginMode(process.env, dev, ip);

	if (mode === 'closed') {
		explainClosed();
		return new Response('Login is not set up, so Yapiba is closed. See README.md.', {
			status: 503
		});
	}

	// An agent comes with a token and nothing else: a cookie is never read here.
	if (event.url.pathname === '/mcp') {
		const bearer = /^Bearer (\S+)$/i.exec(event.request.headers.get('authorization') ?? '')?.[1];
		if (bearer) {
			const db = await getDb(dev);
			const check = bearer.startsWith(ACCESS_START)
				? await checkOAuthToken(db, bearer)
				: await checkToken(db, bearer);
			if (check.ok) {
				const used = limiter.hit(
					`agent:${check.principal.id}`,
					LIMITS.perAgent.max,
					LIMITS.perAgent.windowMs
				);
				if (!used.ok) return tooMany(used.retryAfter);
				event.locals.principal = check.principal;
			}
			// Only wrong tokens are counted, and the token is checked first: a good agent is never
			// held up by another one on the same address that keeps retrying a revoked token.
			const wrong = check.ok
				? null
				: limiter.hit(`bad:${ip}`, LIMITS.badTokens.max, LIMITS.badTokens.windowMs);
			if (!check.ok && check.ownerId) {
				const who: Principal = {
					kind: 'agent',
					id: check.agentId!,
					name: '',
					ownerId: check.ownerId,
					scopes: []
				};
				await audit(db, {
					who,
					action: 'token.refused',
					result: 'denied',
					detail: { [check.reason]: true }
				});
			}
			if (wrong && !wrong.ok) return tooMany(wrong.retryAfter);
		}
		return gate(event) ?? resolve(event);
	}

	if (mode === 'local') {
		await ensureUser(await getDb(dev), LOCAL);
		event.locals.user = { ...LOCAL, role: 'owner', local: true };
		event.locals.principal = principalOf(event.locals.user);
		return gate(event) ?? resolve(event);
	}

	const auth = await getAuth();
	const { pathname } = event.url;
	if (pathname.startsWith('/api/auth/')) {
		// Better Auth counts its own limits by address; it is told the one this server worked out,
		// replacing anything the caller sent.
		const headers = new Headers(event.request.headers);
		headers.set('x-yap-client-ip', ip);
		const request = new Request(event.request, { headers });
		const told = new Proxy(event, {
			get: (target, key) => (key === 'request' ? request : Reflect.get(target, key))
		});
		const answer = await svelteKitHandler({ auth, event: told, resolve, building });
		return pathname.startsWith('/api/auth/callback/') ? backToLogin(answer, event) : answer;
	}

	const session = await auth.api.getSession({ headers: event.request.headers });
	// A session of anyone but the owner counts for nothing: the settings may have changed since.
	const role = session && (await roleOf(await getDb(dev), session.user));
	if (session && role) {
		const { id, name, email } = session.user;
		event.locals.user = { id, name, email, role, local: false };
		event.locals.principal = principalOf(event.locals.user);
	}
	const refused = gate(event);
	if (refused) return refused;
	if (event.locals.user && pathname === '/login') {
		const next = nextAfterSignIn(event.url.searchParams.get('next'));
		return new Response(null, { status: 303, headers: { location: next } });
	}
	return resolve(event);
};

/** The route table decides before any route runs. Returns the refusal, or nothing to go on. */
function gate(event: RequestEvent): Response | undefined {
	const { pathname } = event.url;
	const verdict = decide(event.request.method, pathname, event.locals.principal);
	if (verdict === 'allow') {
		if (crossSite(event.request, event.url, event.locals.principal))
			return new Response('Not from this app.', { status: 403 });
		return;
	}
	if (verdict === 'unlisted') return new Response('Not found.', { status: 404 });
	if (verdict === 'forbidden')
		return new Response('You do not have access to that.', { status: 403 });
	// An agent is told where to sign in (RFC 9728), as JSON and never a redirect or a page.
	if (pathname === '/mcp') {
		const sent = event.request.headers.has('authorization');
		return Response.json(
			{ error: sent ? 'invalid_token' : 'unauthorized', error_description: 'Sign in first.' },
			{
				status: 401,
				headers: {
					'www-authenticate': challengeHeader(
						originOf(event.url),
						sent ? 'invalid_token' : undefined
					),
					'cache-control': 'no-store'
				}
			}
		);
	}
	// Nothing is open to a stranger but the sign-in page.
	if (pathname.startsWith('/api/')) return new Response('Sign in first.', { status: 401 });
	// A connector sent the owner to approve it: back here once signed in.
	if (pathname === '/authorize' && event.request.method === 'GET')
		return new Response(null, {
			status: 303,
			headers: { location: `/login?next=${encodeURIComponent(pathname + event.url.search)}` }
		});
	return new Response(null, { status: 303, headers: { location: '/login' } });
}

const REFUSALS = ['NOT_INVITED', 'EMAIL_NOT_VERIFIED', 'OWNED_BY_ANOTHER'];

/** A sign-in we refused comes back to our own page with the reason, not as bare JSON. */
async function backToLogin(answer: Response, event: RequestEvent): Promise<Response> {
	if (answer.status !== 403) return answer;
	const body = (await answer
		.clone()
		.json()
		.catch(() => null)) as { code?: string } | null;
	if (!body?.code || !REFUSALS.includes(body.code)) return answer;
	const claimToken =
		body.code === 'EMAIL_NOT_VERIFIED' ? event.locals.pendingOwnerClaimToken : undefined;
	const headers = new Headers({
		location: `/login?error=${body.code.toLowerCase()}${claimToken ? '&claim=1' : ''}`
	});
	if (claimToken) {
		const secure = (process.env.BETTER_AUTH_URL ?? '').startsWith('https://') ? '; Secure' : '';
		const maxAge = Math.floor(OWNER_CLAIM_TTL_MS / 1000);
		headers.append(
			'set-cookie',
			`${OWNER_CLAIM_COOKIE}=${claimToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
		);
	}
	return new Response(null, { status: 303, headers });
}

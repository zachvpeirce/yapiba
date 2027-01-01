import { error, type RequestEvent } from '@sveltejs/kit';
import { secretProblem } from './keys.ts';
import { oidcSettings, PROVIDER_KEYS, usesProvider } from './oidc.ts';

/** Roles grant modules. Anything not listed here is refused. */
export type Module = 'people' | 'messaging' | 'tasks';
/** One owner, and agents. No other person signs in. */
export type Role = 'owner';

const GRANTS: Record<Role, Module[]> = {
	owner: ['people', 'messaging', 'tasks']
};

export const modulesFor = (role: Role): Module[] => GRANTS[role] ?? [];

export const can = (user: { role: Role } | null | undefined, module: Module) =>
	!!user && modulesFor(user.role).includes(module);

const LOOPBACK = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
/** What a password needs, and what a provider needs on top of that. */
const PASSWORD_NEEDED = ['BETTER_AUTH_SECRET', 'BETTER_AUTH_URL'];
const NEEDED = [...PROVIDER_KEYS, ...PASSWORD_NEEDED, 'OWNER_EMAIL'];

/** An http address is only fine for this computer: cookies and tokens would cross the network in the clear. */
export function insecureUrl(url: string | undefined): boolean {
	try {
		const u = new URL(url ?? '');
		const host = u.hostname.replace(/^\[|\]$/g, '');
		const here =
			host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';
		return u.protocol !== 'https:' && !here;
	} catch {
		return true;
	}
}

/**
 * The sign-in methods the settings ask for. Any provider setting turns the password off; a
 * provider that is half set up or makes no sense offers nothing, so the app stays closed. This
 * does not say the app is open (`loginMode` does), and the dev-only local login is not listed.
 */
export function loginMethods(env: Record<string, string | undefined> = process.env): {
	password: boolean;
	oidc?: { id: string; name: string };
} {
	if (!usesProvider(env)) return { password: true };
	const settings = oidcSettings(env);
	if (!PROVIDER_KEYS.every((key) => env[key]) || !settings.ok) return { password: false };
	const { id, name } = settings.oidc;
	return { password: false, oidc: { id, name } };
}

/**
 * How this request may sign in. The no-password local login needs all of: a dev server, not
 * NODE_ENV=production, no provider settings, not both password settings, and a browser on this
 * same computer.
 */
export function loginMode(
	env: Record<string, string | undefined>,
	dev: boolean,
	address: string
): 'authentik' | 'password' | 'local' | 'closed' {
	// A provider setting that makes no sense closes the app, like a missing one.
	if (NEEDED.every((key) => env[key]))
		return oidcSettings(env).ok &&
			!insecureUrl(env.BETTER_AUTH_URL) &&
			!secretProblem(env.BETTER_AUTH_SECRET)
			? 'authentik'
			: 'closed';
	const provider = usesProvider(env);
	if (!provider && PASSWORD_NEEDED.every((key) => env[key]))
		return !insecureUrl(env.BETTER_AUTH_URL) && !secretProblem(env.BETTER_AUTH_SECRET)
			? 'password'
			: 'closed';
	// Never in production: not on a dev server started with NODE_ENV=production either.
	const production = env.NODE_ENV === 'production';
	return dev && !production && !provider && LOOPBACK.includes(address) ? 'local' : 'closed';
}

/** Why login settings that are present close the app, in words, or null. Never a setting's value. */
export function closedReason(env: Record<string, string | undefined>): string | null {
	const provider = usesProvider(env);
	const missing = (provider ? NEEDED : PASSWORD_NEEDED).filter((key) => !env[key]);
	if (missing.length) return `login is not set up (missing ${missing.join(', ')})`;
	const oidc = oidcSettings(env);
	if (provider && !oidc.ok) return `a sign-in setting makes no sense (${oidc.problem})`;
	if (insecureUrl(env.BETTER_AUTH_URL))
		return 'BETTER_AUTH_URL is plain http and not this computer; use https';
	return secretProblem(env.BETTER_AUTH_SECRET);
}

/**
 * What an agent may be given, one by one. Read scopes are safe defaults; `:propose` creates tasks
 * waiting for 1-tap approval; `:write` and `messages:send` perform direct mutations or outbound
 * sends when explicitly granted by the owner.
 */
export const SCOPES = [
	'people:read', // names, tier, channels, birthdays
	'people:notes', // notes and "about"
	'people:propose', // propose contact changes (you approve)
	'people:write', // create, update, add notes to, or archive contacts directly
	'tasks:read',
	'tasks:propose', // propose tasks (you approve)
	'tasks:write', // create, update, snooze, or delete/archive tasks directly
	'messages:meta', // who, when, channel, unanswered. No text
	'messages:read', // text. Off by default
	'messages:write', // save reply drafts and update conversation unread/reply/urgency state
	'messages:send', // send, schedule, cancel, and react to messages via outbox guards
	'channels:read', // which channels are on
	'rules:read', // inspect and dry-run YAML automation rules
	'rules:propose', // propose new or updated YAML rules (you approve)
	'rules:write', // create, update, toggle, or delete YAML rules directly
	'agents:read', // local agents: prompts, outputs, questions, limits
	'agents:propose', // propose a new or changed local agent (you approve)
	'agents:write', // create or change local agents directly
	'settings:read', // tiers, notification and general preferences
	'settings:propose', // propose a settings change (you approve)
	'settings:write' // change those settings directly
] as const;
export type Scope = (typeof SCOPES)[number];

/** Who is asking: a signed-in person, or an agent with a token. */
export type Principal =
	| { kind: 'user'; id: string; ownerId: string; role: Role }
	| { kind: 'agent'; id: string; name: string; ownerId: string; scopes: Scope[] };

/** A person may use every scope that their role's modules cover; an agent only what it holds. */
const USER_SCOPES: Record<Role, readonly Scope[]> = {
	owner: SCOPES
};

export function hasScope(who: Principal, scope: Scope): boolean {
	const held = who.kind === 'agent' ? who.scopes : (USER_SCOPES[who.role] ?? []);
	return held.includes(scope);
}

/** The caller, or a 401 (nobody) or 403 (not allowed this). */
export function requireScope(event: Pick<RequestEvent, 'locals'>, scope: Scope): Principal {
	const who = event.locals.principal;
	if (!who) error(401, 'Sign in first.');
	if (!hasScope(who, scope)) error(403, 'You do not have access to that.');
	return who;
}

/** One person is their own owner: every row they have is under their id. */
export const principalOf = (user: { id: string; role: Role }): Principal => ({
	kind: 'user',
	id: user.id,
	ownerId: user.id,
	role: user.role
});

/**
 * Every address the app answers, and who may use it. An address or method not listed here is
 * refused (404) before any route code runs, so a new route is closed until it is added.
 * `access.spec.ts` fails if a route in `src/routes` has no entry. Endpoints still check for
 * themselves as well (they know more, such as which records a save touches).
 */
export type Need =
	| 'public' // nobody needs to be signed in
	| 'signed-in' // any person
	| 'token' // an agent's bearer token, never a cookie
	| 'owner' // the signed-in owner, never an agent
	| Scope; // a person's role or an agent's token must hold this

type Rule = { path: string; methods: string[]; need: Need };
const READ = ['GET', 'HEAD'];

export const ROUTES: Rule[] = [
	{ path: '/login', methods: READ, need: 'public' },
	// The sign-in button's words and the provider's logout address. Nothing secret.
	{ path: '/login/info', methods: READ, need: 'public' },
	// First-run owner claim confirmation (gated by HttpOnly claim cookie + no existing owner).
	{ path: '/login/claim', methods: ['GET', 'POST', 'DELETE'], need: 'public' },
	// First-run owner with a password: needs the code from the server log, and no user yet.
	{ path: '/login/setup', methods: ['GET', 'POST'], need: 'public' },
	{ path: '/healthz', methods: READ, need: 'public' },
	// For monitoring. Keep it off the internet at the reverse proxy.
	{ path: '/readyz', methods: READ, need: 'public' },
	// Better Auth answers these itself, and checks the origin itself.
	{ path: '/api/auth/*', methods: ['GET', 'POST'], need: 'public' },
	// Remote functions would live here: closed unless someone lists them, and never for an agent.
	{ path: '/_app/remote/*', methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], need: 'signed-in' },
	{ path: '/_app/*', methods: READ, need: 'public' },
	{ path: '/mcp', methods: ['GET', 'POST', 'DELETE'], need: 'token' },
	// Connectors (claude.ai) sign in with OAuth. These carry no cookie: what they say about the
	// server, registering a client and swapping a code for a token. Rate limited in hooks.
	{ path: '/.well-known/*', methods: [...READ, 'OPTIONS'], need: 'public' },
	{ path: '/register', methods: ['POST', 'OPTIONS'], need: 'public' },
	{ path: '/token', methods: ['POST', 'OPTIONS'], need: 'public' },
	// The owner approves a connection as one of their agents: never an agent, never a stranger.
	{ path: '/authorize', methods: ['GET', 'POST'], need: 'owner' },
	// The Google sync screen posts its own form actions (connect, preview, sync, ...). Each one
	// checks again for itself.
	{ path: '/settings/contacts', methods: ['POST'], need: 'people:read' },
	{ path: '/settings/general', methods: ['POST'], need: 'owner' },
	// The backup is all your people and notes. Listed before the screens, so it wins.
	{ path: '/settings/general/backup', methods: ['GET'], need: 'owner' },
	// Which source messages come from, and the Matrix connection. Also before the screens.
	{ path: '/settings/channels/source', methods: ['GET', 'POST'], need: 'owner' },
	// Signing bridges in to their networks.
	{ path: '/settings/channels/matrix/sign-in', methods: ['GET', 'POST'], need: 'owner' },
	// Screens. The app draws them in the browser; what they show comes from the API below.
	{ path: '/', methods: READ, need: 'signed-in' },
	{ path: '/tasks', methods: READ, need: 'signed-in' },
	{ path: '/messages', methods: READ, need: 'signed-in' },
	{ path: '/messages/new', methods: READ, need: 'signed-in' },
	{ path: '/people/*', methods: READ, need: 'signed-in' },
	{ path: '/thread/*', methods: READ, need: 'signed-in' },
	{ path: '/group/*', methods: READ, need: 'signed-in' },
	{ path: '/settings/*', methods: READ, need: 'signed-in' },
	{ path: '/setup', methods: READ, need: 'owner' },
	// Data.
	{ path: '/api/records', methods: ['POST'], need: 'signed-in' },
	// Agents and their tokens: only the owner, never an agent.
	{ path: '/api/agents', methods: ['GET', 'POST'], need: 'owner' },
	{ path: '/api/agents/*', methods: ['PATCH', 'DELETE', 'POST'], need: 'owner' },
	// Local agents, model endpoints, and YAML automation rules: owner only, never an agent.
	{ path: '/api/providers', methods: ['GET', 'POST'], need: 'owner' },
	{ path: '/api/providers/*', methods: ['PATCH', 'DELETE', 'POST'], need: 'owner' },
	{ path: '/api/local-agents', methods: ['GET', 'POST'], need: 'owner' },
	{ path: '/api/local-agents/*', methods: ['PATCH', 'DELETE', 'POST'], need: 'owner' },
	// Applying an agent's proposed settings change: the owner's tap, never a token.
	{ path: '/api/settings', methods: ['GET'], need: 'owner' },
	{ path: '/api/settings/*', methods: ['POST'], need: 'owner' },
	{ path: '/api/rules', methods: ['GET', 'POST'], need: 'owner' },
	{ path: '/api/rules/*', methods: ['GET', 'PATCH', 'DELETE', 'POST'], need: 'owner' },
	{ path: '/api/audit', methods: ['GET'], need: 'owner' },
	// Beeper Server setup, token storage, and sending toggle: owner only, never an agent.
	{ path: '/api/beeper/setup', methods: ['GET', 'POST'], need: 'owner' },
	{ path: '/api/drafts', methods: ['GET'], need: 'messages:meta' },
	{ path: '/api/drafts/*', methods: ['PATCH', 'DELETE'], need: 'messages:meta' },
	{ path: '/api/messages', methods: ['POST'], need: 'messages:meta' },
	{ path: '/api/messages/live', methods: ['GET'], need: 'messages:meta' },
	{ path: '/api/messages/file', methods: ['GET', 'PUT'], need: 'messages:meta' },
	// The search boxes: people, tasks and group names.
	{ path: '/api/search', methods: ['POST'], need: 'owner' },
	// Devices that are notified while the app is closed (web push and UnifiedPush).
	{ path: '/api/push', methods: ['GET'], need: 'owner' },
	{ path: '/api/push/*', methods: ['POST', 'PATCH', 'DELETE'], need: 'owner' },
	{ path: '/api/google/callback', methods: ['GET'], need: 'people:read' }
];

const matches = (pattern: string, path: string) =>
	pattern.endsWith('/*')
		? path === pattern.slice(0, -2) || path.startsWith(pattern.slice(0, -1))
		: path === pattern;

export type Verdict = 'allow' | 'unlisted' | 'unauthenticated' | 'forbidden';

export function decide(method: string, address: string, who: Principal | null): Verdict {
	// `/messages/` is `/messages`: SvelteKit redirects it later.
	const path = address.length > 1 ? address.replace(/\/+$/, '') : address;
	const rule = ROUTES.find((r) => matches(r.path, path) && r.methods.includes(method));
	if (!rule) return 'unlisted';
	if (rule.need === 'public') return 'allow';
	if (!who) return 'unauthenticated';
	// An agent is let in on the token routes and nowhere else; a cookie never is.
	if (rule.need === 'token') return who.kind === 'agent' ? 'allow' : 'unauthenticated';
	if (who.kind === 'agent') return 'forbidden';
	if (rule.need === 'signed-in') return 'allow';
	if (rule.need === 'owner')
		return who.kind === 'user' && who.role === 'owner' ? 'allow' : 'forbidden';
	return hasScope(who, rule.need) ? 'allow' : 'forbidden';
}

/**
 * Another website must not act with your cookie. A browser says where a request came from;
 * one that says another site, or another address, is refused. Better Auth checks its own
 * paths, and a bearer token carries no cookie, so neither is checked here.
 */
export function crossSite(request: Request, url: URL, who: Principal | null): boolean {
	if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return false;
	if (who?.kind === 'agent' && url.pathname === '/mcp') return false;
	if (url.pathname.startsWith('/api/auth/')) return false;
	// No cookie is read here: a code is only worth something with its PKCE secret.
	if (url.pathname === '/token' || url.pathname === '/register') return false;
	const origin = request.headers.get('origin');
	if (origin && origin !== url.origin) return true;
	return request.headers.get('sec-fetch-site') === 'cross-site';
}

/** The signed-in owner, never an agent: for managing agents, tokens and the log. */
export function requireOwner(event: Pick<RequestEvent, 'locals'>) {
	const who = event.locals.principal;
	if (!who) error(401, 'Sign in first.');
	if (who.kind !== 'user' || who.role !== 'owner') error(403, 'You do not have access to that.');
	return who;
}

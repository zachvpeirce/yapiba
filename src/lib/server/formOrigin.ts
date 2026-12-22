/**
 * SvelteKit refuses a form POST that carries no `Origin` header, before any hook runs. That is
 * right for pages, but OAuth clients that are programs (claude.ai's servers, the MCP SDK) post
 * `application/x-www-form-urlencoded` to /token with no Origin, as RFC 6749 asks.
 *
 * This fills in this server's own origin on exactly that request: a POST to /token, a form body,
 * no Origin. A browser always sends an Origin on a cross-site post, so a page can never be
 * mistaken for one of these; and /token reads no cookie (a code is worth nothing without its
 * PKCE secret). Every other request is left as it came.
 */
import http from 'node:http';

type Env = Record<string, string | undefined>;

export function needsOrigin(
	req: Pick<http.IncomingMessage, 'method' | 'url' | 'headers'>
): boolean {
	if (req.method !== 'POST' || req.headers.origin) return false;
	const path = (req.url ?? '').split('?')[0];
	const type = (req.headers['content-type'] ?? '').toLowerCase();
	return path === '/token' && type.startsWith('application/x-www-form-urlencoded');
}

/** The origin SvelteKit will compare with: ORIGIN if set, else as adapter-node reads the request. */
export function ownOrigin(headers: http.IncomingHttpHeaders, env: Env = process.env): string {
	if (env.ORIGIN) return env.ORIGIN;
	const proto = (env.PROTOCOL_HEADER && headers[env.PROTOCOL_HEADER.toLowerCase()]) || 'http';
	const host = (env.HOST_HEADER && headers[env.HOST_HEADER.toLowerCase()]) || headers.host || '';
	return `${Array.isArray(proto) ? proto[0] : proto}://${Array.isArray(host) ? host[0] : host}`;
}

const held = globalThis as { yapFormOrigin?: boolean };

export function allowTokenForms(env: Env = process.env) {
	if (held.yapFormOrigin) return;
	held.yapFormOrigin = true;
	const emit = http.Server.prototype.emit;
	http.Server.prototype.emit = function (
		this: http.Server,
		event: string | symbol,
		...args: unknown[]
	) {
		if (event === 'request') {
			const req = args[0] as http.IncomingMessage;
			if (needsOrigin(req)) req.headers.origin = ownOrigin(req.headers, env);
		}
		return Reflect.apply(emit, this, [event, ...args]);
	} as typeof emit;
}

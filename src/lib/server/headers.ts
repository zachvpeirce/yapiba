/** Headers every answer carries. The page policy (CSP) is set by SvelteKit, in vite.config.ts. */
type Env = Record<string, string | undefined>;

const PERMISSIONS =
	'camera=(), microphone=(self), geolocation=(), payment=(), usb=(), interest-cohort=()';

/** What to add to an answer for this address. Existing headers are never overwritten. */
export function securityHeaders(path: string, env: Env): Record<string, string> {
	const headers: Record<string, string> = {
		'x-content-type-options': 'nosniff',
		// Not 'no-referrer': a browser then sends "Origin: null" on a plain form post, even to this
		// site, and SvelteKit refuses it as cross-site ("Connect Google Contacts" is such a form).
		// 'same-origin' keeps the address from other sites all the same.
		'referrer-policy': 'same-origin',
		'permissions-policy': PERMISSIONS,
		'x-frame-options': 'DENY',
		'cross-origin-opener-policy': 'same-origin'
	};
	// Personal data is not kept by a browser cache or a proxy.
	if (
		path.startsWith('/api/') ||
		path === '/mcp' ||
		['/token', '/register', '/authorize'].includes(path)
	)
		headers['cache-control'] = 'no-store';
	// Only where the address is https. Without it a browser would hold a plain http address to
	// a rule it can never meet. No preload and no subdomains: that is for the owner of the domain.
	if ((env.BETTER_AUTH_URL ?? '').startsWith('https://')) {
		headers['strict-transport-security'] = 'max-age=31536000';
	}
	return headers;
}

export function withSecurityHeaders(response: Response, path: string, env: Env): Response {
	const add = securityHeaders(path, env);
	const missing = Object.entries(add).filter(([name]) => !response.headers.has(name));
	if (!missing.length) return response;
	try {
		for (const [name, value] of missing) response.headers.set(name, value);
		return response;
	} catch {
		// A redirect made by fetch or Response.redirect has headers that cannot be changed.
		const copy = new Response(response.body, response);
		for (const [name, value] of missing) copy.headers.set(name, value);
		return copy;
	}
}

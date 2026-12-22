import { dev } from '$app/env';
import { requireOwner } from '#lib/server/access.ts';
import { listAgents } from '#lib/server/agents.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { approve, originOf, readAuthorize, type AuthorizeRequest } from '#lib/server/oauth.ts';
import type { RequestHandler } from './$types';

const esc = (s: string) =>
	s.replace(
		/[&<>"']/g,
		(c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!
	);

/** Scopes that change things, or send: said plainly on the page. */
const strong = (scope: string) => scope.endsWith(':write') || scope === 'messages:send';

const page = (body: string, formAction: string[] = []) =>
	new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to Yapiba</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#14171c}
main{max-width:34rem;margin:0 auto;padding:1.5rem 1rem}
.card{background:#fff;border:1px solid #d9dde3;border-radius:.5rem;padding:1rem;margin:.75rem 0}
h1{font-size:1.25rem;margin:.5rem 0}
label.agent{display:block;cursor:pointer}
label.agent:has(input:checked){border-color:#2563eb;box-shadow:0 0 0 1px #2563eb}
.scopes{display:flex;flex-wrap:wrap;gap:.25rem;margin:.4rem 0 0}
.chip{font-size:.78rem;border:1px solid #d9dde3;border-radius:.3rem;padding:0 .4rem;background:#f1f3f6}
.chip.strong{background:#fff1e0;border-color:#f0b35a;color:#7a3e00}
.row{display:flex;gap:.5rem;margin-top:1rem}
button{font:inherit;padding:.5rem 1rem;border-radius:.4rem;border:1px solid #b8bec8;background:#fff;cursor:pointer}
button.go{background:#2563eb;border-color:#2563eb;color:#fff}
.muted{color:#5b6472;font-size:.88rem}
</style></head><body><main>${body}</main></body></html>`,
		{
			headers: {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': 'no-store',
				// The page has no script. After the form the browser is sent on to the connector,
				// and form-action also governs that redirect, so its origin is named here.
				'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${formAction.join(' ')}; frame-ancestors 'none'; base-uri 'none'`
			}
		}
	);

const sorry = (message: string, status = 400) => {
	const r = page(`<h1>Cannot connect</h1><div class="card">${esc(message)}</div>`);
	return new Response(r.body, { status, headers: r.headers });
};

function sendBack(
	request: { redirectUri: string; state: string | null },
	origin: string,
	params: Record<string, string>
) {
	const to = new URL(request.redirectUri);
	for (const [k, v] of Object.entries(params)) to.searchParams.set(k, v);
	if (request.state !== null) to.searchParams.set('state', request.state);
	to.searchParams.set('iss', origin);
	return new Response(null, {
		status: 303,
		headers: { location: to.toString(), 'cache-control': 'no-store' }
	});
}

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const origin = originOf(event.url);
	const db = await getDb(dev);
	const read = await readAuthorize(db, event.url.searchParams, `${origin}/mcp`);
	if (!read.ok && read.fatal) return sorry(read.message);
	if (!read.ok)
		return sendBack(read, origin, { error: read.error, error_description: read.message });
	const { client } = read.request;
	const agents = (await listAgents(db, who.ownerId)).filter((a) => a.enabled);
	const cards = agents
		.map(
			(
				a,
				i
			) => `<label class="card agent"><input type="radio" name="agent" value="${esc(a.id)}"${i === 0 ? ' checked' : ''} required>
<strong>${esc(a.name)}</strong>
<div class="scopes">${
				a.scopes.length
					? a.scopes
							.map((s) => `<span class="chip${strong(s) ? ' strong' : ''}">${esc(s)}</span>`)
							.join('')
					: '<span class="muted">No scopes: it can only say who it is.</span>'
			}</div>${
				a.scopes.some(strong)
					? '<div class="muted">Highlighted scopes let it change things or send messages.</div>'
					: ''
			}</label>`
		)
		.join('');
	const form = agents.length
		? `<form method="post" action="/authorize"><input type="hidden" name="q" value="${esc(event.url.search.slice(1))}">${cards}
<p class="muted">The connection gets exactly the scopes of the agent you pick, no more. Change them any time in Settings → Agents; switching the agent off or removing it ends the connection.</p>
<div class="row"><button class="go" name="decision" value="approve">Allow</button><button name="decision" value="deny" formnovalidate>Cancel</button></div></form>`
		: `<div class="card">There is no agent to connect as. Add one in Settings → Agents, then try again.</div>
<form method="post" action="/authorize"><input type="hidden" name="q" value="${esc(event.url.search.slice(1))}"><button name="decision" value="deny">Cancel</button></form>`;
	return page(
		`<h1>Connect “${esc(client.name)}” to Yapiba?</h1>
<p class="muted">Signed in as the owner of ${esc(origin)}. Choose which agent this connection acts as.</p>${form}`,
		[new URL(read.request.redirectUri).origin]
	);
};

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const origin = originOf(event.url);
	const form = await event.request.formData().catch(() => null);
	const q = form?.get('q');
	if (typeof q !== 'string') return sorry('That did not work.');
	const db = await getDb(dev);
	const read = await readAuthorize(db, new URLSearchParams(q), `${origin}/mcp`);
	if (!read.ok && read.fatal) return sorry(read.message);
	if (!read.ok)
		return sendBack(read, origin, { error: read.error, error_description: read.message });
	const request: AuthorizeRequest = read.request;
	const agentId = form?.get('agent');
	if (form?.get('decision') !== 'approve' || typeof agentId !== 'string') {
		await audit(db, { who, action: 'oauth.deny', result: 'ok' });
		return sendBack(request, origin, { error: 'access_denied' });
	}
	const code = await approve(db, who.ownerId, agentId, request);
	if (!code) {
		await audit(db, { who, action: 'oauth.approve', target: agentId, result: 'failed' });
		return sorry('That agent is not available. Go back to your connector and try again.');
	}
	await audit(db, { who, action: 'oauth.approve', target: agentId, result: 'ok' });
	return sendBack(request, origin, { code });
};

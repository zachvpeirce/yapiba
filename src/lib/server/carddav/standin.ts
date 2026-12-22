/**
 * A pretend CardDAV server, in memory, for tests. It speaks real XML over a local port. Made-up
 * contacts only.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { escapeXml } from './xml.ts';

export const LOGIN = { username: 'tester', password: 'made-up' };

export async function standIn(cards: Record<string, string> = {}) {
	let version = 0;
	const book = new Map<string, { etag: string; card: string }>();
	const writes: string[] = [];
	const methods = new Set<string>();
	const put = (name: string, card: string) => {
		book.set(`/me/book/${name}`, { etag: `"e${++version}"`, card });
	};
	for (const [name, card] of Object.entries(cards)) put(name, card);

	const multistatus = (responses: string[]) =>
		`<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav">${responses.join('')}</multistatus>`;
	const response = (href: string, props: string) =>
		`<response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
	const bookProps =
		'<resourcetype><collection/><C:addressbook/></resourcetype><displayname>Contacts</displayname>';

	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) body += chunk;
		const path = req.url!;
		const method = req.method!;
		methods.add(method);
		const answer = (status: number, text = '', headers: Record<string, string> = {}) => {
			res.writeHead(status, headers);
			res.end(text);
		};
		const expected = Buffer.from(`${LOGIN.username}:${LOGIN.password}`).toString('base64');
		if (req.headers.authorization !== `Basic ${expected}`) return answer(401);

		if (path === '/.well-known/carddav') return answer(301, '', { location: '/' });
		if (method === 'PROPFIND') {
			const depth = req.headers.depth;
			if (path === '/me/book/') {
				const all = [response(path, bookProps)];
				if (depth === '1') {
					for (const [href, c] of book) {
						all.push(response(href, `<getetag>${c.etag}</getetag><resourcetype/>`));
					}
				}
				return answer(207, multistatus(all));
			}
			if (path === '/me/' && depth === '1') {
				return answer(207, multistatus([response('/me/book/', bookProps)]));
			}
			const link = body.includes('current-user-principal')
				? '<current-user-principal><href>/me/</href></current-user-principal>'
				: body.includes('addressbook-home-set')
					? '<C:addressbook-home-set><href>/me/</href></C:addressbook-home-set>'
					: '<resourcetype><collection/></resourcetype>';
			return answer(207, multistatus([response(path, link)]));
		}
		if (method === 'REPORT') {
			const hrefs = [...body.matchAll(/<d:href>([^<]*)<\/d:href>/g)].map((m) => m[1]);
			return answer(
				207,
				multistatus(
					hrefs.flatMap((href) => {
						const c = book.get(href);
						return c
							? response(
									href,
									`<getetag>${c.etag}</getetag><C:address-data>${escapeXml(c.card)}</C:address-data>`
								)
							: [];
					})
				)
			);
		}
		const current = book.get(path);
		if (method === 'GET') {
			return current ? answer(200, current.card, { etag: current.etag }) : answer(404);
		}
		if (method === 'PUT') {
			const match = req.headers['if-match'];
			if (match ? current?.etag !== match : current) return answer(412);
			writes.push(`${match ? 'update' : 'create'} ${path}`);
			put(path.split('/').at(-1)!, body);
			return answer(201);
		}
		answer(405);
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

	return {
		url,
		writes,
		methods,
		get: (name: string) => book.get(`/me/book/${name}`)?.card,
		names: () => [...book.keys()].map((k) => k.split('/').at(-1)!),
		/** As if edited on a phone. */
		put,
		/** As if deleted on a phone. */
		remove: (name: string) => book.delete(`/me/book/${name}`),
		close: () => new Promise((resolve) => server.close(resolve))
	};
}

/**
 * The few CardDAV calls the sync needs (RFC 6352). There is no call that deletes anything.
 * A contact is only ever replaced on top of the copy that was read (`If-Match`).
 */
import { escapeXml, find, findAll, parseXml, type Element } from './xml.ts';

const DAV = 'DAV:';
const CARD = 'urn:ietf:params:xml:ns:carddav';

export type Login = { url: string; username: string; password: string };

export class CardDavError extends Error {
	constructor(
		readonly status: number,
		message = `The address book server answered ${status}`
	) {
		super(message);
	}
}

export type Book = { url: string; name: string };
export type Listed = { href: string; etag: string };
export type Stored = Listed & { card: string };

export type CardDavClient = ReturnType<typeof cardDav>;

const MULTIGET = 100;

export function cardDav({ url, username, password }: Login) {
	const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
	const start = new URL(url);

	/**
	 * Follows redirects by hand, so the method and body go along. The password never goes over an
	 * unencrypted connection unless that is the address the owner typed.
	 */
	async function request(
		address: URL,
		method: string,
		headers: Record<string, string> = {},
		body?: string
	): Promise<{ response: Response; address: URL }> {
		for (let hops = 0; hops < 5; hops++) {
			if (address.protocol !== 'https:' && address.origin !== start.origin) {
				throw new CardDavError(0, 'The server pointed to an address that is not encrypted.');
			}
			const response = await fetch(address, {
				method,
				headers: { authorization, ...headers },
				body,
				redirect: 'manual',
				signal: AbortSignal.timeout(30_000)
			});
			const next = response.headers.get('location');
			if (response.status < 300 || response.status >= 400 || !next) return { response, address };
			address = new URL(next, address);
		}
		throw new CardDavError(0, 'The server sent the request round in circles.');
	}

	async function ask(address: URL, method: 'PROPFIND' | 'REPORT', depth: string, body: string) {
		const answer = await request(
			address,
			method,
			{ depth, 'content-type': 'application/xml; charset=utf-8' },
			body
		);
		const { status } = answer.response;
		if (status === 401 || status === 403) {
			throw new CardDavError(status, 'The server did not accept the user name and password.');
		}
		if (status !== 207) throw new CardDavError(status);
		return { xml: parseXml(await answer.response.text()), address: answer.address };
	}

	const propfind = (address: URL, depth: string, props: string) =>
		ask(
			address,
			'PROPFIND',
			depth,
			`<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="${CARD}"><d:prop>${props}</d:prop></d:propfind>`
		);

	/** Each resource with the properties the server did give, and its address. */
	function responses(xml: Element, base: URL) {
		return findAll(xml, DAV, 'response').map((r) => ({
			href: new URL(find(r, DAV, 'href')?.text.trim() ?? '', base).href,
			response: r
		}));
	}

	const isBook = (r: Element) => {
		const type = find(r, DAV, 'resourcetype');
		return !!type && !!find(type, CARD, 'addressbook');
	};

	async function linkAt(address: URL, ns: string, name: string) {
		const prefix = ns === DAV ? 'd' : 'c';
		const { xml, address: at } = await propfind(address, '0', `<${prefix}:${name}/>`);
		const found = find(xml, ns, name);
		const href = found && find(found, DAV, 'href')?.text.trim();
		return href ? new URL(href, at) : undefined;
	}

	/** The address books, from whatever address the owner typed: a book, a server or a domain. */
	async function books(): Promise<Book[]> {
		const listIn = async (address: URL, depth: string) => {
			const { xml, address: at } = await propfind(
				address,
				depth,
				'<d:resourcetype/><d:displayname/>'
			);
			return responses(xml, at)
				.filter((r) => isBook(r.response))
				.map((r) => ({
					url: r.href,
					name: find(r.response, DAV, 'displayname')?.text.trim() || 'Contacts'
				}));
		};
		/** A wrong password is worth saying; any other miss means try the next way. */
		const attempt = async <T>(work: () => Promise<T>) => {
			try {
				return await work();
			} catch (error) {
				if (!(error instanceof CardDavError) || [401, 403].includes(error.status)) throw error;
			}
		};

		const given = await attempt(() => listIn(start, '0'));
		if (given?.length) return given;
		const principal =
			(await attempt(() => linkAt(start, DAV, 'current-user-principal'))) ??
			(await attempt(() =>
				linkAt(new URL('/.well-known/carddav', start), DAV, 'current-user-principal')
			));
		const home = principal && (await linkAt(principal, CARD, 'addressbook-home-set'));
		const found = home
			? await listIn(home, '1')
			: ((await attempt(() => listIn(start, '1'))) ?? []);
		if (!found.length) throw new CardDavError(404, 'No address book was found at that address.');
		return found;
	}

	/** Every contact in the book, by name and version. */
	async function list(book: string): Promise<Listed[]> {
		const { xml, address } = await propfind(new URL(book), '1', '<d:getetag/><d:resourcetype/>');
		return responses(xml, address).flatMap(({ href, response }) => {
			const etag = find(response, DAV, 'getetag')?.text.trim();
			const type = find(response, DAV, 'resourcetype');
			return etag && !type?.children.length ? [{ href, etag }] : [];
		});
	}

	async function read(book: string, hrefs: string[]): Promise<Stored[]> {
		const out: Stored[] = [];
		for (let i = 0; i < hrefs.length; i += MULTIGET) {
			const wanted = hrefs
				.slice(i, i + MULTIGET)
				.map((h) => `<d:href>${escapeXml(new URL(h).pathname)}</d:href>`)
				.join('');
			const { xml, address } = await ask(
				new URL(book),
				'REPORT',
				'1',
				`<?xml version="1.0"?><c:addressbook-multiget xmlns:d="DAV:" xmlns:c="${CARD}"><d:prop><d:getetag/><c:address-data/></d:prop>${wanted}</c:addressbook-multiget>`
			);
			for (const { href, response } of responses(xml, address)) {
				const etag = find(response, DAV, 'getetag')?.text.trim();
				const card = find(response, CARD, 'address-data')?.text;
				if (etag && card) out.push({ href, etag, card });
			}
		}
		return out;
	}

	async function get(href: string): Promise<Stored> {
		const { response } = await request(new URL(href), 'GET', { accept: 'text/vcard' });
		if (!response.ok) throw new CardDavError(response.status);
		return { href, etag: response.headers.get('etag') ?? '', card: await response.text() };
	}

	/**
	 * Writes one contact: over the version `etag`, or only if nothing is there yet. 'stale' when
	 * the server holds something else. Answers with the card as the server kept it.
	 */
	async function put(href: string, card: string, etag?: string): Promise<Stored | 'stale'> {
		const { response } = await request(
			new URL(href),
			'PUT',
			{
				'content-type': 'text/vcard; charset=utf-8',
				...(etag ? { 'if-match': etag } : { 'if-none-match': '*' })
			},
			card
		);
		if (response.status === 412) return 'stale';
		if (!response.ok) throw new CardDavError(response.status);
		return get(href);
	}

	return { books, list, read, put };
}

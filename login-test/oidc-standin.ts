/**
 * A pretend OpenID Connect provider for trying the real sign-in against the production build.
 * It approves whoever the test says is "at the door", and signs real RS256 tokens.
 */
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Person = { sub: string; email: string; emailVerified: boolean; name?: string };

const b64 = (input: Buffer | string) => Buffer.from(input).toString('base64url');

export class Standin {
	/** Who is signed in at the provider: the next sign-in is as them. */
	atTheDoor: Person | null = null;
	/** Answer every request with 503, as a provider that is down does. */
	down = false;
	port = 0;
	requests: string[] = [];
	private server: Server;
	private codes = new Map<string, { person: Person; nonce?: string; challenge?: string }>();
	private tokens = new Map<string, Person>();
	private key = generateKeyPairSync('rsa', { modulusLength: 2048 });
	readonly clientId = 'yap-test';
	readonly clientSecret = 'standin-secret';

	constructor() {
		this.server = createServer((req, res) => void this.handle(req, res));
	}

	get issuer() {
		return `http://localhost:${this.port}`;
	}

	async start() {
		await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
		this.port = (this.server.address() as AddressInfo).port;
	}
	stop() {
		this.server.closeAllConnections();
		this.server.close();
	}

	private sign(claims: object) {
		const header = b64(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }));
		const body = b64(JSON.stringify(claims));
		const signature = createSign('RSA-SHA256')
			.update(`${header}.${body}`)
			.sign(this.key.privateKey);
		return `${header}.${body}.${b64(signature)}`;
	}

	private claims(person: Person) {
		return {
			sub: person.sub,
			email: person.email,
			email_verified: person.emailVerified,
			name: person.name ?? person.email
		};
	}

	private async handle(req: IncomingMessage, res: import('node:http').ServerResponse) {
		const url = new URL(req.url ?? '/', this.issuer);
		this.requests.push(`${req.method} ${url.pathname}`);
		const send = (status: number, body: object | string, headers: Record<string, string> = {}) => {
			res.writeHead(status, { 'content-type': 'application/json', ...headers });
			res.end(typeof body === 'string' ? body : JSON.stringify(body));
		};
		if (this.down) return send(503, { error: 'down' });

		if (url.pathname === '/.well-known/openid-configuration') {
			return send(200, {
				issuer: this.issuer,
				authorization_endpoint: `${this.issuer}/authorize`,
				token_endpoint: `${this.issuer}/token`,
				userinfo_endpoint: `${this.issuer}/userinfo`,
				jwks_uri: `${this.issuer}/jwks`,
				end_session_endpoint: `${this.issuer}/end`,
				id_token_signing_alg_values_supported: ['RS256'],
				response_types_supported: ['code'],
				subject_types_supported: ['public'],
				code_challenge_methods_supported: ['S256']
			});
		}
		if (url.pathname === '/jwks') {
			const jwk = this.key.publicKey.export({ format: 'jwk' });
			return send(200, { keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }] });
		}
		if (url.pathname === '/authorize') {
			if (!this.atTheDoor) return send(400, { error: 'nobody is signed in' });
			const code = randomBytes(16).toString('hex');
			this.codes.set(code, {
				person: this.atTheDoor,
				nonce: url.searchParams.get('nonce') ?? undefined,
				challenge: url.searchParams.get('code_challenge') ?? undefined
			});
			const back = new URL(url.searchParams.get('redirect_uri')!);
			back.searchParams.set('code', code);
			back.searchParams.set('state', url.searchParams.get('state') ?? '');
			back.searchParams.set('iss', this.issuer);
			return send(302, '', { location: back.href });
		}
		if (url.pathname === '/token' && req.method === 'POST') {
			const form = new URLSearchParams(await text(req));
			const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')?.[1];
			const [id, secret] = basic
				? Buffer.from(basic, 'base64').toString().split(':').map(decodeURIComponent)
				: [form.get('client_id'), form.get('client_secret')];
			const found = this.codes.get(form.get('code') ?? '');
			if (id !== this.clientId || secret !== this.clientSecret || !found) {
				return send(400, { error: 'invalid_grant' });
			}
			this.codes.delete(form.get('code')!);
			if (found.challenge) {
				const verifier = form.get('code_verifier') ?? '';
				const made = createHash('sha256').update(verifier).digest('base64url');
				if (made !== found.challenge) return send(400, { error: 'invalid_grant', why: 'pkce' });
			}
			const now = Math.floor(Date.now() / 1000);
			const access = randomBytes(16).toString('hex');
			this.tokens.set(access, found.person);
			return send(200, {
				access_token: access,
				token_type: 'Bearer',
				expires_in: 3600,
				id_token: this.sign({
					iss: this.issuer,
					aud: this.clientId,
					iat: now,
					exp: now + 3600,
					nonce: found.nonce,
					...this.claims(found.person)
				})
			});
		}
		if (url.pathname === '/userinfo') {
			const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '';
			const person = this.tokens.get(token);
			return person ? send(200, this.claims(person)) : send(401, { error: 'invalid_token' });
		}
		return send(404, { error: 'not found' });
	}
}

async function text(req: IncomingMessage) {
	const parts: Buffer[] = [];
	for await (const part of req) parts.push(part as Buffer);
	return Buffer.concat(parts).toString();
}

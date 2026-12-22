/** A pretend Beeper holding made-up chats, for tests and for trying the screens. */
import { createHash } from 'node:crypto';
import { createServer, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
	BeeperError,
	type BeeperAccount,
	type BeeperApi,
	type BeeperChat,
	type BeeperMessage,
	type BeeperUser
} from './api.ts';
import { SETUP_BEARER, type SasEmoji } from './setup.ts';

export type Pretend = {
	accounts: BeeperAccount[];
	chats: BeeperChat[];
	messages: Record<string, BeeperMessage[]>;
	/** By account. */
	contacts?: Record<string, BeeperUser[]>;
	/** By the address a message gives. */
	files?: Record<string, { type: string; data: Uint8Array }>;
};

export const gvAccount: BeeperAccount = { accountID: 'gv', network: 'Google Voice' };

/** A one-to-one Google Voice chat. The id holds the number, as the real ones do. */
export function gvChat(number: string, name: string, extra: Partial<BeeperChat> = {}): BeeperChat {
	return {
		id: `!chat-${number}:pretend`,
		accountID: 'gv',
		type: 'single',
		title: name,
		unreadCount: 0,
		participants: {
			items: [
				{ id: '@me:pretend', isSelf: true },
				{ id: `@googlevoice_${number}:pretend`, fullName: name }
			]
		},
		...extra
	};
}

/** Messages for a chat, one a day or so apart, ending at `end`. */
export function history(
	chat: BeeperChat,
	count: number,
	end: Date,
	apart = 86_400_000
): BeeperMessage[] {
	const other = chat.participants!.items!.find((p) => !p.isSelf)!;
	return Array.from({ length: count }, (_, i) => {
		const mine = i % 3 === 2;
		return {
			id: `${chat.id}#${i}`,
			sortKey: String(i).padStart(8, '0'),
			senderID: mine ? '@me:pretend' : other.id,
			senderName: mine ? 'Me' : other.fullName,
			isSender: mine,
			timestamp: new Date(end.getTime() - (count - 1 - i) * apart).toISOString(),
			type: 'TEXT',
			text: `Made-up message ${i + 1}`
		};
	});
}

/** Sets each chat's last activity from its messages. */
export function settle(pretend: Pretend) {
	for (const chat of pretend.chats) {
		const times = (pretend.messages[chat.id] ?? []).map((m) => Date.parse(m.timestamp));
		if (times.length) chat.lastActivity = new Date(Math.max(...times)).toISOString();
	}
	return pretend;
}

/** How the pretend Beeper treats sends. Tests change it and read what arrived. */
export type Sending = {
	token: string;
	sent: { chatId: string; text: string; attachment?: object; replyTo?: string }[];
	/** Reactions added and taken off, in order. */
	reacted?: { chatId: string; messageId: string; key: string; on: boolean }[];
	/** Chats marked read or unread, in order. */
	marked?: { chatId: string; as: 'read' | 'unread'; messageId?: string }[];
	/** Files handed over, in order. */
	uploads?: { name: string; type: string; bytes: Uint8Array }[];
	/** Chats asked for, in order. */
	started?: { path: string; body: Record<string, unknown> }[];
	/** An error status to answer the making of a chat with. The chat is made all the same. */
	startAnswer?: number;
	/** An error status to answer a send with. */
	answer?: number;
	status?: 'SUCCESS' | 'PENDING' | 'FAIL_PERMANENT';
};

export type FakeVerification = {
	id: string;
	state: 'requested' | 'ready' | 'comparing' | 'confirmed' | 'done' | 'cancelled';
	/** Left out, the other device asked. */
	direction?: 'incoming' | 'outgoing';
	otherDeviceName: string;
	/** Cancelled and forgotten, but still listed as it was. */
	forgotten?: boolean;
	emojis?: SasEmoji[];
	cancelReason?: string;
};

export type FakeSetup = {
	state: 'needs_login' | 'awaiting_code' | 'needs_verification' | 'ready';
	matrixLoggedIn: boolean;
	e2eeVerified: boolean;
	validCode: string;
	expiredCodes: Set<string>;
	codeExpired: boolean;
	validRecoveryKey: string;
	issuedToken: string;
	tokenIssued: boolean;
	requireVerification: boolean;
	omitTokenOnResponse: boolean;
	/** When true, remote device must also call `remoteConfirm` before state becomes `ready`. */
	waitForRemoteConfirm: boolean;
	/** Once signed in, take only the real token, as Beeper Server does. */
	requireToken: boolean;
	/** A cancelled request stays listed, and nothing more can be done to it. */
	staleAfterCancel: boolean;
	sasEmojis: SasEmoji[];
	verifications: FakeVerification[];
	calls: { method: string; path: string; bearer?: string }[];
	lastEmail?: string;
	requestId: string;
	remoteAccept(id: string): void;
	remoteCancel(id: string, reason?: string): void;
	remoteConfirm(id: string): void;
};

// The shapes Beeper Server's own API client declares (@beeper/desktop-api).
const wireState = (state: string) => state.replaceAll('_', '-');

function wireActions(v: FakeVerification) {
	if (v.state === 'requested') {
		return v.direction === 'outgoing' ? ['cancel'] : ['accept', 'cancel'];
	}
	if (v.state === 'ready') return ['sas.start', 'cancel'];
	if (v.state === 'comparing') return ['sas.confirm', 'cancel'];
	return v.state === 'confirmed' ? ['cancel'] : [];
}

function wireVerification(v: FakeVerification) {
	return {
		id: v.id,
		state: v.state === 'comparing' ? 'sas_ready' : v.state,
		direction: v.direction ?? 'incoming',
		availableActions: wireActions(v),
		otherDevice: { id: 'PRETEND', name: v.otherDeviceName },
		...(v.emojis && { sas: { emojis: v.emojis.map((e) => e.emoji).join(' ') } }),
		...(v.cancelReason && { error: { code: 'm.user', reason: v.cancelReason } })
	};
}

const DEFAULT_EMOJIS: SasEmoji[] = [
	{ emoji: '🐶', description: 'Dog' },
	{ emoji: '🚀', description: 'Rocket' },
	{ emoji: '☁️', description: 'Cloud' },
	{ emoji: '☂️', description: 'Umbrella' },
	{ emoji: '🔑', description: 'Key' },
	{ emoji: '🌏', description: 'Globe' },
	{ emoji: '🎸', description: 'Guitar' }
];

export function createFakeSetup(
	initial: Partial<
		Pick<
			FakeSetup,
			| 'state'
			| 'validCode'
			| 'codeExpired'
			| 'validRecoveryKey'
			| 'issuedToken'
			| 'requireVerification'
			| 'omitTokenOnResponse'
			| 'waitForRemoteConfirm'
			| 'requireToken'
			| 'staleAfterCancel'
		>
	> = {}
): FakeSetup {
	const state = initial.state ?? 'needs_login';
	const matrixLoggedIn = state === 'needs_verification' || state === 'ready';
	const e2eeVerified = state === 'ready';
	const setup: FakeSetup = {
		state,
		matrixLoggedIn,
		e2eeVerified,
		validCode: initial.validCode ?? '123456',
		expiredCodes: new Set(['000000']),
		codeExpired: initial.codeExpired ?? false,
		validRecoveryKey: initial.validRecoveryKey ?? 'FAKE-REC-KEY-0001',
		issuedToken: initial.issuedToken ?? 'fake-issued-beeper-token',
		tokenIssued: matrixLoggedIn,
		requireVerification: initial.requireVerification ?? true,
		omitTokenOnResponse: initial.omitTokenOnResponse ?? false,
		waitForRemoteConfirm: initial.waitForRemoteConfirm ?? false,
		requireToken: initial.requireToken ?? false,
		staleAfterCancel: initial.staleAfterCancel ?? false,
		sasEmojis: DEFAULT_EMOJIS,
		verifications: [],
		calls: [],
		requestId: 'fake-req-1',
		remoteAccept(id: string) {
			const v = setup.verifications.find((item) => item.id === id);
			if (v && v.state === 'requested') v.state = 'ready';
		},
		remoteCancel(id: string, reason = 'Cancelled on other device') {
			const v = setup.verifications.find((item) => item.id === id);
			if (v && v.state !== 'done') {
				v.state = 'cancelled';
				v.cancelReason = reason;
			}
		},
		remoteConfirm(id: string) {
			const v = setup.verifications.find((item) => item.id === id);
			if (v && (v.state === 'confirmed' || v.state === 'comparing')) {
				v.state = 'done';
				setup.e2eeVerified = true;
				setup.state = 'ready';
			}
		}
	};
	return setup;
}

/** One short WebSocket text frame, as a server sends it. */
function frame(text: string) {
	const body = Buffer.from(text);
	const head =
		body.length < 126 ? [0x81, body.length] : [0x81, 126, body.length >> 8, body.length & 255];
	return Buffer.concat([Buffer.from(head), body]);
}

export function standin(pretend: Pretend, pageSize = 20) {
	/** Every request made, so a test can see what was asked. */
	const asked: string[] = [];
	const api: BeeperApi = {
		async accounts() {
			asked.push('accounts');
			return structuredClone(pretend.accounts);
		},
		async chats(cursor) {
			asked.push('chats');
			const start = Number(cursor ?? 0);
			const end = start + 200;
			return structuredClone({
				items: pretend.chats.slice(start, end),
				hasMore: end < pretend.chats.length,
				oldestCursor: String(end)
			});
		},
		async chat(chatId) {
			asked.push(`chat ${chatId}`);
			const found = pretend.chats.find((c) => c.id === chatId);
			if (!found) throw new BeeperError('Beeper answered 404.');
			return structuredClone(found);
		},
		async contacts(accountId, cursor) {
			asked.push(`contacts ${accountId} ${cursor ?? ''}`);
			const list = pretend.contacts?.[accountId] ?? [];
			const start = Number(cursor ?? 0);
			const end = start + pageSize;
			return structuredClone({
				items: list.slice(start, end),
				hasMore: end < list.length,
				oldestCursor: String(end)
			});
		},
		async messages(chatId, cursor) {
			asked.push(`messages ${chatId} ${cursor ?? ''}`);
			const newestFirst = [...(pretend.messages[chatId] ?? [])].sort((a, b) =>
				b.sortKey!.localeCompare(a.sortKey!)
			);
			const older = cursor ? newestFirst.filter((m) => m.sortKey! < cursor) : newestFirst;
			const items = older.slice(0, pageSize);
			return structuredClone({
				items,
				hasMore: older.length > pageSize,
				oldestCursor: items.at(-1)?.sortKey ?? null
			});
		},
		async message(chatId, messageId) {
			asked.push(`message ${chatId} ${messageId}`);
			const found = pretend.messages[chatId]?.find((m) => m.id === messageId);
			if (!found) throw new BeeperError('Beeper answered 404.');
			return structuredClone(found);
		},
		async asset(url, range) {
			asked.push(`asset ${url}`);
			const found = pretend.files?.[url];
			if (!found) throw new BeeperError('Beeper answered 404.');
			const part = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
			const start = part ? Number(part[1]) : 0;
			const end = part?.[2] ? Number(part[2]) : found.data.length - 1;
			const body = new Uint8Array(found.data.subarray(start, end + 1));
			return new Response(body, {
				status: part ? 206 : 200,
				headers: {
					'content-type': found.type,
					'content-length': String(body.length),
					'accept-ranges': 'bytes',
					...(part && { 'content-range': `bytes ${start}-${end}/${found.data.length}` })
				}
			});
		}
	};

	/** Everyone listening on the WebSocket, once they have subscribed. */
	const listeners = new Set<Duplex>();

	/** Tells them what Beeper would: the kind of change, and where. */
	function emit(type: string, chatID: string) {
		const event = { type, chatID, ids: [], seq: 1, ts: Date.now() };
		for (const socket of listeners) socket.write(frame(JSON.stringify(event)));
	}

	/** Drops everyone listening, as a closed Beeper would. */
	function hangUp() {
		for (const socket of listeners) socket.destroy();
		listeners.clear();
	}

	function accept(request: IncomingMessage, socket: Duplex, token: string) {
		socket.on('error', () => {});
		if (request.url !== '/v1/ws' || request.headers.authorization !== `Bearer ${token}`) {
			return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
		}
		const key = createHash('sha1')
			.update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
			.digest('base64');
		socket.write(
			'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
				`Sec-WebSocket-Accept: ${key}\r\n\r\n`
		);
		socket.on('data', (data: Buffer) => {
			// A close frame; otherwise the only thing a client says here is what to subscribe to.
			if ((data[0] & 0x0f) === 8) {
				listeners.delete(socket);
				return socket.end(Buffer.from([0x88, 0]));
			}
			asked.push('subscribe');
			listeners.add(socket);
			socket.write(frame(JSON.stringify({ type: 'subscriptions.updated', chatIDs: ['*'] })));
		});
		socket.on('close', () => listeners.delete(socket));
		socket.write(frame(JSON.stringify({ type: 'ready', version: 1, chatIDs: [] })));
	}

	/** Answers like Beeper over HTTP, so the real client can be tried. */
	/** A new chat with these people, or for one person by number, listed from now on. */
	function startChat(
		asked: {
			accountID: string;
			type?: 'group';
			title?: string;
			participantIDs?: string[];
			user?: { phoneNumber?: string; username?: string };
		},
		n: number
	) {
		const known = pretend.contacts?.[asked.accountID] ?? [];
		const others: BeeperUser[] = asked.participantIDs
			? asked.participantIDs.map((id) => known.find((u) => u.id === id)!)
			: [{ id: `@new-${n}:pretend`, ...asked.user }];
		const chat: BeeperChat = {
			id: `!new-${n}:pretend`,
			accountID: asked.accountID,
			type: asked.type ?? 'single',
			title: asked.title ?? others[0].fullName ?? others[0].phoneNumber,
			unreadCount: 0,
			participants: { items: [{ id: '@me:pretend', isSelf: true }, ...others] }
		};
		pretend.chats.push(chat);
		pretend.messages[chat.id] = [];
		return chat;
	}

	function serve(port: number, token: string, sending?: Sending, setup?: FakeSetup) {
		const readBody = async (req: IncomingMessage) => {
			let raw = '';
			for await (const chunk of req) raw += chunk;
			if (!raw) return {};
			try {
				return JSON.parse(raw) as Record<string, unknown>;
			} catch {
				return {};
			}
		};

		const server = createServer(async (request, response) => {
			const url = new URL(request.url!, 'http://127.0.0.1');
			const send = (status: number, body: unknown) => {
				response.writeHead(status, { 'content-type': 'application/json' });
				response.end(JSON.stringify(body));
			};
			const bearer = request.headers.authorization;
			const validReadToken =
				(!!token && bearer === `Bearer ${token}`) ||
				(!!setup?.tokenIssued && bearer === `Bearer ${setup.issuedToken}`);
			const maySend =
				!!sending &&
				(bearer === `Bearer ${sending.token}` ||
					(!!setup?.tokenIssued && bearer === `Bearer ${setup.issuedToken}`));

			if (url.pathname === '/v1/info' && request.method === 'GET') {
				return send(200, { version: 'fake-beeper-server' });
			}

			// Headless Beeper Server setup endpoints (authenticated with placeholder bearer).
			if (setup && url.pathname.startsWith('/v1/app/setup')) {
				const reply = (v: FakeVerification) =>
					send(200, {
						session: { state: wireState(setup.state) },
						verification: wireVerification(v)
					});
				setup.calls.push({ method: request.method ?? 'GET', path: url.pathname, bearer });
				const signingIn = /\/setup\/(start|email|response)$/.test(url.pathname);
				const wanted =
					setup.requireToken && setup.tokenIssued && !signingIn ? setup.issuedToken : SETUP_BEARER;
				if (bearer !== `Bearer ${wanted}`) return send(401, { error: 'Invalid token' });

				if (request.method === 'GET' && url.pathname === '/v1/app/setup') {
					return send(200, {
						state: wireState(setup.state),
						matrix: {
							loggedIn: setup.matrixLoggedIn,
							...(setup.matrixLoggedIn && { userID: '@pretend:beeper.local' })
						},
						e2ee: {
							verified: setup.e2eeVerified,
							needsVerification: setup.matrixLoggedIn && !setup.e2eeVerified,
							hasRecoveryKey: true
						},
						verification: {
							required: setup.matrixLoggedIn && !setup.e2eeVerified,
							state: setup.e2eeVerified ? 'verified' : setup.matrixLoggedIn ? 'required' : 'none'
						}
					});
				}
				if (request.method === 'POST' && url.pathname === '/v1/app/setup/start') {
					return send(200, { setupRequestID: setup.requestId, signInMethods: ['email'] });
				}
				if (request.method === 'POST' && url.pathname === '/v1/app/setup/email') {
					const body = await readBody(request);
					if (body.setupRequestID !== setup.requestId) return send(400, { error: 'Required' });
					const email = typeof body.email === 'string' ? body.email.trim() : '';
					if (!email || !email.includes('@')) return send(400, { error: 'invalid_email' });
					setup.lastEmail = email;
					setup.codeExpired = false;
					setup.state = 'awaiting_code';
					return send(200, { ok: true });
				}
				if (request.method === 'POST' && url.pathname === '/v1/app/setup/response') {
					const body = await readBody(request);
					if (body.setupRequestID !== setup.requestId) return send(400, { error: 'Required' });
					const code = String(body.response ?? '').trim();
					if (setup.codeExpired || setup.expiredCodes.has(code)) {
						return send(410, { error: 'code_expired' });
					}
					if (code !== setup.validCode) {
						return send(401, { error: 'invalid_code' });
					}
					setup.matrixLoggedIn = true;
					setup.tokenIssued = !setup.omitTokenOnResponse;
					setup.e2eeVerified = !setup.requireVerification;
					setup.state = setup.requireVerification ? 'needs_verification' : 'ready';
					return send(200, {
						session: { state: wireState(setup.state) },
						matrix: {
							loggedIn: true,
							userID: '@pretend:beeper.local',
							...(setup.omitTokenOnResponse ? {} : { accessToken: setup.issuedToken })
						}
					});
				}
				if (request.method === 'GET' && url.pathname === '/v1/app/setup/verifications') {
					return send(200, { items: setup.verifications.map(wireVerification) });
				}
				if (request.method === 'POST' && url.pathname === '/v1/app/setup/verifications') {
					const v: FakeVerification = {
						id: `ver-${setup.verifications.length + 1}`,
						state: 'requested',
						direction: 'outgoing',
						otherDeviceName: 'Pretend Phone'
					};
					setup.verifications.push(v);
					return reply(v);
				}
				if (
					request.method === 'POST' &&
					url.pathname === '/v1/app/setup/verification/recovery-key'
				) {
					const body = await readBody(request);
					const key = typeof body.recoveryKey === 'string' ? body.recoveryKey.trim() : '';
					if (key !== setup.validRecoveryKey) {
						return send(400, { error: 'invalid_recovery_key' });
					}
					setup.e2eeVerified = true;
					setup.state = 'ready';
					return send(200, { verified: true });
				}
				const verMatch =
					/^\/v1\/app\/setup\/verifications\/([^/]+)\/(accept|cancel|sas\/start|sas\/confirm|qr\/confirm-scanned)$/.exec(
						url.pathname
					);
				if (request.method === 'POST' && verMatch) {
					const id = decodeURIComponent(verMatch[1]);
					const action = verMatch[2];
					const v = setup.verifications.find((item) => item.id === id);
					if (!v) return send(404, { error: 'not_found' });
					if (v.forgotten) {
						return send(500, {
							error: `SDKError: ${action}Verification failed: unknown transaction ID`
						});
					}
					if (action === 'cancel' && setup.staleAfterCancel) {
						v.forgotten = true;
						return reply(v);
					}
					if (action === 'accept' && v.direction === 'outgoing') {
						return send(400, { error: 'not_incoming' });
					}
					if (action === 'cancel') {
						v.state = 'cancelled';
						v.cancelReason = 'Cancelled';
						return reply(v);
					}
					if (v.state === 'cancelled') return send(409, { error: 'verification_cancelled' });
					if (action === 'accept') {
						v.state = 'ready';
						return reply(v);
					}
					if (action === 'sas/start') {
						v.state = 'comparing';
						v.emojis = structuredClone(setup.sasEmojis);
						return reply(v);
					}
					if (action === 'sas/confirm') {
						if (setup.waitForRemoteConfirm) {
							v.state = 'confirmed';
						} else {
							v.state = 'done';
							setup.e2eeVerified = true;
							setup.state = 'ready';
						}
						return reply(v);
					}
					if (action === 'qr/confirm-scanned') {
						v.state = 'done';
						setup.e2eeVerified = true;
						setup.state = 'ready';
						return reply(v);
					}
				}
				if (request.method === 'POST' && url.pathname === '/v1/app/setup/verifications/qr/scan') {
					setup.e2eeVerified = true;
					setup.state = 'ready';
					return send(200, { ok: true });
				}
				return send(404, { error: 'unknown_setup_endpoint' });
			}

			const one = /^\/v1\/chats\/([^/]+)\/messages\/([^/]+)$/.exec(url.pathname);
			if (request.method === 'POST' && url.pathname === '/v1/assets/upload') {
				if (!maySend) return send(403, {});
				const chunks: Buffer[] = [];
				for await (const chunk of request) chunks.push(chunk);
				const form = await new Response(Buffer.concat(chunks), {
					headers: { 'content-type': request.headers['content-type']! }
				}).formData();
				const file = form.get('file') as File;
				const uploads = (sending.uploads ??= []);
				uploads.push({
					name: String(form.get('fileName')),
					type: String(form.get('mimeType')),
					bytes: new Uint8Array(await file.arrayBuffer())
				});
				return send(200, { uploadID: `upload-${uploads.length}` });
			}
			const reaction = /^\/v1\/chats\/([^/]+)\/messages\/([^/]+)\/reactions(?:\/([^/]+))?$/.exec(
				url.pathname
			);
			if (reaction && (request.method === 'POST' || request.method === 'DELETE')) {
				if (!sending) return send(405, {});
				if (!maySend) return send(403, {});
				let body = '';
				for await (const chunk of request) body += chunk;
				const on = request.method === 'POST';
				const key = on ? JSON.parse(body).reactionKey : decodeURIComponent(reaction[3]);
				(sending.reacted ??= []).push({
					chatId: decodeURIComponent(reaction[1]),
					messageId: decodeURIComponent(reaction[2]),
					key,
					on
				});
				if (sending.answer) return send(sending.answer, {});
				return send(200, { success: true });
			}
			const marking = /^\/v1\/chats\/([^/]+)\/(read|unread)$/.exec(url.pathname);
			if (marking && request.method === 'POST') {
				if (!sending) return send(405, {});
				if (!maySend) return send(403, {});
				const { messageID } = await readBody(request);
				(sending.marked ??= []).push({
					chatId: decodeURIComponent(marking[1]),
					as: marking[2] as 'read' | 'unread',
					...(typeof messageID === 'string' && { messageId: messageID })
				});
				return send(200, {});
			}
			if (request.method === 'POST') {
				if (sending && (url.pathname === '/v1/chats' || url.pathname === '/v1/chats/start')) {
					if (!maySend) return send(403, {});
					let body = '';
					for await (const chunk of request) body += chunk;
					const asked = JSON.parse(body);
					(sending.started ??= []).push({ path: url.pathname, body: asked });
					const made = startChat(asked, sending.started.length);
					if (sending.startAnswer) return send(sending.startAnswer, {});
					return send(200, made);
				}
				const to = /^\/v1\/chats\/([^/]+)\/messages$/.exec(url.pathname);
				if (!sending || !to) return send(405, {});
				if (!maySend) return send(403, {});
				let body = '';
				for await (const chunk of request) body += chunk;
				const chatID = decodeURIComponent(to[1]);
				const { text = '', attachment, replyToMessageID } = JSON.parse(body);
				sending.sent.push({
					chatId: chatID,
					text,
					...(attachment && { attachment }),
					...(replyToMessageID && { replyTo: replyToMessageID })
				});
				if (sending.answer) return send(sending.answer, {});
				return send(200, { chatID, pendingMessageID: `pending-${sending.sent.length}` });
			}
			if (request.method !== 'GET') return send(405, {});
			if (one && maySend) {
				const number = decodeURIComponent(one[2]).replace('pending-', '');
				const status = sending.status;
				return send(200, { id: `final-${number}`, ...(status && { sendStatus: { status } }) });
			}
			const searched = /^\/v1\/accounts\/([^/]+)\/contacts$/.exec(url.pathname);
			if (searched && (maySend || validReadToken)) {
				const asked = (url.searchParams.get('query') ?? '').trim().toLowerCase();
				const digits = asked.replace(/\D/g, '');
				const known = pretend.contacts?.[decodeURIComponent(searched[1])] ?? [];
				const items = known.filter((u) =>
					digits
						? u.phoneNumber?.replace(/\D/g, '').includes(digits)
						: asked.replace(/^@/, '') &&
							[u.fullName, u.username].some((n) =>
								n?.toLowerCase().includes(asked.replace(/^@/, ''))
							)
				);
				return send(200, { items });
			}
			if (!validReadToken) return send(401, {});
			const cursor = url.searchParams.get('cursor') ?? undefined;
			if (url.pathname === '/v1/accounts') return send(200, await api.accounts());
			if (url.pathname === '/v1/chats') return send(200, await api.chats(cursor));
			const book = /^\/v1\/accounts\/([^/]+)\/contacts\/list$/.exec(url.pathname);
			if (book) return send(200, await api.contacts(decodeURIComponent(book[1]), cursor));
			const chat = /^\/v1\/chats\/([^/]+)\/messages$/.exec(url.pathname);
			if (chat) return send(200, await api.messages(decodeURIComponent(chat[1]), cursor));
			if (url.pathname === '/v1/assets/serve') {
				try {
					const file = await api.asset(url.searchParams.get('url') ?? '', request.headers.range);
					response.writeHead(file.status, Object.fromEntries(file.headers));
					return response.end(Buffer.from(await file.arrayBuffer()));
				} catch {
					return send(404, {});
				}
			}
			if (one) {
				try {
					const [, chatId, messageId] = one.map(decodeURIComponent);
					return send(200, await api.message(chatId, messageId));
				} catch {
					return send(404, {});
				}
			}
			const single = /^\/v1\/chats\/([^/]+)$/.exec(url.pathname);
			if (single) {
				try {
					return send(200, await api.chat(decodeURIComponent(single[1])));
				} catch {
					return send(404, {});
				}
			}
			send(404, {});
		});
		server.on('upgrade', (request, socket) => accept(request, socket, token));
		return server.listen(port, '127.0.0.1');
	}

	return { api, asked, serve, emit, hangUp };
}

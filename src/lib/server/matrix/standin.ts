/**
 * A pretend Matrix server with a WhatsApp bridge, holding made-up chats, for tests. It speaks
 * HTTP on a loopback port, so what reads and sends is tested through real requests.
 *
 * It follows the Matrix client-server API and the shapes mautrix bridges write. Those are
 * checked against a real server in the phase 0 trial (`deploy/matrix/trial/`).
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const SERVER = 'pretend.localhost';
export const ME = `@owner:${SERVER}`;
export const BOT = `@whatsappbot:${SERVER}`;

/** The bridge's account for someone, by their number's digits. */
export const ghost = (digits: string) => `@whatsapp_${digits}:${SERVER}`;

export type PretendEvent = {
	event_id: string;
	type: string;
	sender: string;
	origin_server_ts: number;
	content: Record<string, unknown>;
	state_key?: string;
	redacts?: string;
	unsigned?: Record<string, unknown>;
};

export type PretendRoom = {
	id: string;
	state: PretendEvent[];
	/** Oldest first. Messages, reactions, edits and redactions. */
	timeline: PretendEvent[];
	unread: number;
	/** The event your read receipt is on. */
	readUpTo?: string;
	markedUnread?: boolean;
};

export type PretendMatrix = {
	rooms: PretendRoom[];
	profiles: Record<string, Record<string, unknown>>;
	/** By the path of an `mxc://` address: `server/mediaId`. */
	media: Record<string, { type: string; data: Uint8Array }>;
};

let made = 0;
/** Lasting ids, as a real server's are: the same event keeps its id. */
const eventId = () => `$pretend${++made}`;

export function event(
	type: string,
	sender: string,
	content: Record<string, unknown>,
	at: Date,
	extra: Partial<PretendEvent> = {}
): PretendEvent {
	return { event_id: eventId(), type, sender, content, origin_server_ts: at.getTime(), ...extra };
}

export const text = (sender: string, body: string, at: Date) =>
	event('m.room.message', sender, { msgtype: 'm.text', body }, at);

type Person = { digits: string; name: string };

/** A WhatsApp chat as the bridge makes it: one person for a one-to-one, a name for a group. */
export function room(
	id: string,
	people: Person[],
	options: { group?: string; timeline?: PretendEvent[]; unread?: number } = {}
): PretendRoom {
	const at = new Date(0);
	const member = (userId: string, name: string) =>
		event('m.room.member', userId, { membership: 'join', displayname: name }, at, {
			state_key: userId
		});
	const name = options.group ?? `${people[0].name} (WA)`;
	return {
		id: `!${id}:${SERVER}`,
		state: [
			event('m.room.create', BOT, { room_version: '12' }, at, { state_key: '' }),
			event('m.room.name', BOT, { name }, at, { state_key: '' }),
			event(
				'm.bridge',
				BOT,
				{
					bridgebot: BOT,
					protocol: { id: 'whatsapp', displayname: 'WhatsApp' },
					channel: { id, displayname: name, 'fi.mau.receiver': options.group ? undefined : '100' },
					...(!options.group && { 'com.beeper.room_type': 'dm' })
				},
				at,
				{ state_key: `fi.mau.whatsapp://whatsapp/${id}` }
			),
			member(ME, 'Me'),
			member(BOT, 'WhatsApp bridge bot'),
			...people.map((p) => member(ghost(p.digits), `${p.name} (WA)`))
		],
		timeline: options.timeline ?? [],
		unread: options.unread ?? 0
	};
}

/** One one-to-one chat and one group, enough for most tests. */
export function example(end = new Date('2026-12-07T18:00:00Z')): PretendMatrix {
	const alex = { digits: '15555550101', name: 'Alex R' };
	const sam = { digits: '15555550102', name: 'Sam T' };
	const before = (minutes: number) => new Date(end.getTime() - minutes * 60_000);
	return {
		rooms: [
			room('alex', [alex], {
				unread: 1,
				timeline: [
					text(ME, 'Made-up message 1', before(30)),
					text(ghost(alex.digits), 'Made-up message 2', before(0))
				]
			}),
			room('crew', [alex, sam], {
				group: 'Made-up crew',
				timeline: [text(ghost(sam.digits), 'Made-up group message', before(60))]
			})
		],
		profiles: Object.fromEntries(
			[alex, sam].map((p) => [
				ghost(p.digits),
				{
					displayname: `${p.name} (WA)`,
					'com.beeper.bridge.identifiers': [`tel:+${p.digits}`]
				}
			])
		),
		media: {}
	};
}

type SyncFilter = { room?: { rooms?: string[]; timeline?: { limit?: number } } };

export type Behaviour = {
	/** What the next sends are answered with, having taken the message. */
	sendAnswer?: number;
	/** Take a send, then drop the connection: it may have gone. */
	dropSend?: boolean;
	/** What the making of a chat is answered with, having made it. */
	startAnswer?: number;
	/** Digits the bridge finds nobody by. */
	unknownNumbers?: string[];
	/** Refuse the token. */
	expired?: boolean;
	/** The bridge's own word for its login. */
	bridgeState?: 'CONNECTED' | 'CONNECTING' | 'BACKFILLING' | 'BAD_CREDENTIALS' | 'LOGGED_OUT';
};

export async function matrixStandin(pretend: PretendMatrix = example()) {
	const token = 'pretend-matrix-token';
	const provisioningSecret = 'pretend-provisioning-secret';
	const behaviour: Behaviour = {};
	/** Every request, as `METHOD /path`, so a test can see that reading only reads. */
	const asked: string[] = [];
	/** Events taken from a send or a reaction, in order. A repeated transaction adds nothing. */
	const sent: { roomId: string; type: string; content: Record<string, unknown> }[] = [];
	const transactions = new Map<string, string>();
	const uploads: { type: string; data: Uint8Array }[] = [];
	/** Chats asked for, in order. */
	const started: { path: string; body: Record<string, unknown> }[] = [];

	/** How far the timeline has got, for `/sync`. */
	let position = 0;
	const arrivals: { at: number; roomId: string; event: PretendEvent }[] = [];
	const waiting = new Set<() => void>();

	/** Something arrives, or you send it: `/sync` hears of it. */
	function arrive(roomId: string, added: PretendEvent) {
		const found = pretend.rooms.find((r) => r.id === roomId);
		if (!found) throw new Error('No such pretend room.');
		found.timeline.push(added);
		arrivals.push({ at: ++position, roomId, event: added });
		for (const wake of waiting) wake();
	}

	const server = createServer((request, response) => {
		handle(request, response).catch(() => response.destroy());
	});

	async function body(request: IncomingMessage) {
		const parts: Buffer[] = [];
		for await (const part of request) parts.push(part as Buffer);
		return Buffer.concat(parts);
	}

	function json(response: ServerResponse, status: number, value: unknown) {
		response.writeHead(status, { 'content-type': 'application/json' });
		response.end(JSON.stringify(value));
	}
	const refuse = (response: ServerResponse, status: number, errcode: string) =>
		json(response, status, { errcode, error: 'Pretend refusal.' });

	const receipts = (r: PretendRoom) =>
		r.readUpTo
			? [{ type: 'm.receipt', content: { [r.readUpTo]: { 'm.read': { [ME]: { ts: 0 } } } } }]
			: [];

	function syncSince(since: number | undefined, filter: SyncFilter) {
		const rooms = pretend.rooms.flatMap((r) => {
			if (filter.room?.rooms && !filter.room.rooms.includes(r.id)) return [];
			const fresh =
				since === undefined ? r.timeline.slice(-(filter.room?.timeline?.limit ?? 10)) : [];
			if (since !== undefined) {
				fresh.push(
					...arrivals.filter((a) => a.at > since && a.roomId === r.id).map((a) => a.event)
				);
				if (!fresh.length) return [];
			}
			const entry = {
				state: { events: since === undefined ? r.state : [] },
				timeline: { events: fresh },
				ephemeral: { events: since === undefined ? receipts(r) : [] },
				account_data: {
					events:
						since === undefined && r.markedUnread
							? [{ type: 'm.marked_unread', content: { unread: true } }]
							: []
				},
				unread_notifications: { notification_count: r.unread }
			};
			return [[r.id, entry]];
		});
		return { next_batch: String(position), rooms: { join: Object.fromEntries(rooms) } };
	}

	/** What was typed into a pretend sign-in. */
	const typed: Record<string, string>[] = [];
	let signedOut = false;
	const scans = new Set<() => void>();

	const stepOf = (type: string, stepId: string, extra: object) => ({
		login_id: 'process-1',
		type,
		step_id: stepId,
		txn_id: 'txn-1',
		instructions: 'Made-up instructions',
		...extra
	});
	const shows = (type: string, data: string) =>
		stepOf('display_and_wait', `made.up.${type}`, { display_and_wait: { type, data } });

	async function signingIn(
		method: string,
		[what, action, ...rest]: string[],
		raw: Buffer,
		response: ServerResponse
	) {
		if (what === 'logout') {
			signedOut = true;
			return json(response, 200, {});
		}
		if (method === 'GET' && action === 'flows') {
			return json(response, 200, {
				flows: [
					{ id: 'qr', name: 'QR code', description: 'Scan a QR code with your phone.' },
					{ id: 'phone', name: 'Pairing code', description: 'Type a code into your phone.' },
					{ id: 'cookies', name: 'Cookies', description: 'Sign in on the site.' }
				]
			});
		}
		if (action === 'cancel') return json(response, 200, {});
		if (action === 'start') {
			if (rest[0] === 'qr') return json(response, 200, shows('qr', 'made-up-qr-data'));
			if (rest[0] === 'cookies') {
				const source = { type: 'cookie', name: 'session' };
				return json(
					response,
					200,
					stepOf('cookies', 'made.up.cookies', {
						cookies: { url: 'https://example.com/', fields: [{ id: 'session', sources: [source] }] }
					})
				);
			}
			const fields = [{ id: 'phone_number', type: 'phone_number', name: 'Phone number' }];
			return json(response, 200, stepOf('user_input', 'made.up.phone', { user_input: { fields } }));
		}
		// step/{process}/{stepId}/{type}
		const [, , type] = rest;
		if (type === 'display_and_wait') {
			await new Promise<void>((resolve) => {
				scans.add(resolve);
				response.on('close', resolve);
			});
			if (response.destroyed) return;
			signedOut = false;
			return json(response, 200, stepOf('complete', 'made.up.done', { complete: {} }));
		}
		const sent = JSON.parse(raw.toString() || '{}') as Record<string, string>;
		if (sent.phone_number && !sent.phone_number.startsWith('+')) {
			return json(response, 400, { errcode: 'X', error: 'Use the international format.' });
		}
		typed.push(sent);
		return json(
			response,
			200,
			type === 'cookies' ? stepOf('complete', 'made.up.done', {}) : shows('code', 'MADE-UP1')
		);
	}

	async function handle(request: IncomingMessage, response: ServerResponse) {
		const url = new URL(request.url ?? '/', 'http://pretend');
		const method = request.method ?? 'GET';
		asked.push(`${method} ${url.pathname}`);
		const parts = url.pathname.split('/').map(decodeURIComponent);
		const bearer = request.headers.authorization?.replace(/^Bearer /, '');

		if (
			url.pathname.startsWith('/_matrix/provision/v3/login') ||
			url.pathname.startsWith('/_matrix/provision/v3/logout')
		) {
			if (bearer !== provisioningSecret) return refuse(response, 401, 'M_UNKNOWN_TOKEN');
			return signingIn(method, parts.slice(4), await body(request), response);
		}
		const making =
			/^\/_matrix\/provision\/v3\/(resolve_identifier|create_dm|create_group)\/(.+)$/.exec(
				url.pathname
			);
		if (making) {
			if (bearer !== provisioningSecret) return refuse(response, 401, 'M_UNKNOWN_TOKEN');
			const [, what, of] = making;
			const digits = decodeURIComponent(of).replace(/\D/g, '');
			if (what === 'resolve_identifier') {
				if (behaviour.unknownNumbers?.includes(digits)) {
					return refuse(response, 404, 'M_NOT_FOUND');
				}
				return json(response, 200, { id: digits });
			}
			const told = JSON.parse((await body(request)).toString() || '{}');
			const numbers: string[] = what === 'create_dm' ? [digits] : told.participants;
			const name = `new-${started.length + 1}`;
			started.push({ path: url.pathname, body: told });
			const people = numbers.map((n) => ({ digits: n, name: `+${n}` }));
			const added = room(name, people, { group: told.name?.name });
			pretend.rooms.push(added);
			for (const n of numbers) {
				pretend.profiles[ghost(n)] ??= { 'com.beeper.bridge.identifiers': [`tel:+${n}`] };
			}
			if (behaviour.startAnswer) return refuse(response, behaviour.startAnswer, 'M_UNKNOWN');
			return json(
				response,
				200,
				what === 'create_dm' ? { dm_room_mxid: added.id } : { mxid: added.id }
			);
		}
		if (url.pathname === '/_matrix/provision/v3/whoami') {
			if (bearer !== provisioningSecret) return refuse(response, 401, 'M_UNKNOWN_TOKEN');
			const state = behaviour.bridgeState ?? 'CONNECTED';
			return json(response, 200, {
				network: { displayname: 'WhatsApp', network_id: 'whatsapp' },
				logins: signedOut ? [] : [{ id: '100', name: '+100', state: { state_event: state } }]
			});
		}
		if (url.pathname === '/_matrix/client/versions') {
			return json(response, 200, { versions: ['v1.16'] });
		}
		if (behaviour.expired || bearer !== token) return refuse(response, 401, 'M_UNKNOWN_TOKEN');

		// /_matrix/media/v3/upload
		if (method === 'POST' && url.pathname === '/_matrix/media/v3/upload') {
			const data = new Uint8Array(await body(request));
			uploads.push({ type: request.headers['content-type'] ?? '', data });
			const id = `upload${uploads.length}`;
			pretend.media[`${SERVER}/${id}`] = { type: uploads.at(-1)!.type, data };
			return json(response, 200, { content_uri: `mxc://${SERVER}/${id}` });
		}
		// /_matrix/client/v1/media/download/{server}/{mediaId}
		if (method === 'GET' && url.pathname.startsWith('/_matrix/client/v1/media/download/')) {
			const file = pretend.media[`${parts[6]}/${parts[7]}`];
			if (!file) return refuse(response, 404, 'M_NOT_FOUND');
			response.writeHead(200, { 'content-type': file.type, 'content-length': file.data.length });
			return response.end(file.data);
		}

		const [, , , version, what, id, action, first, second] = parts;
		if (version !== 'v3' && version !== 'v1') return refuse(response, 404, 'M_UNRECOGNIZED');

		if (method === 'GET' && what === 'account' && id === 'whoami') {
			return json(response, 200, { user_id: ME });
		}
		if (method === 'GET' && what === 'joined_rooms') {
			return json(response, 200, { joined_rooms: pretend.rooms.map((r) => r.id) });
		}
		if (method === 'GET' && what === 'profile') {
			const profile = pretend.profiles[id];
			return profile ? json(response, 200, profile) : refuse(response, 404, 'M_NOT_FOUND');
		}
		if (method === 'GET' && what === 'sync') {
			const since = url.searchParams.get('since');
			const from = since === null ? undefined : Number(since);
			const patience = Number(url.searchParams.get('timeout') ?? 0);
			if (from !== undefined && from >= position && patience) {
				await new Promise<void>((resolve) => {
					const wake = () => {
						clearTimeout(timer);
						waiting.delete(wake);
						resolve();
					};
					const timer = setTimeout(wake, patience);
					waiting.add(wake);
					response.on('close', wake);
				});
			}
			const filter = JSON.parse(url.searchParams.get('filter') ?? '{}') as SyncFilter;
			return json(response, 200, syncSince(from, filter));
		}

		const flag = /\/user\/[^/]+\/rooms\/([^/]+)\/account_data\/m\.marked_unread$/.exec(
			url.pathname
		);
		if (method === 'PUT' && flag) {
			const room = pretend.rooms.find((r) => r.id === decodeURIComponent(flag[1]));
			if (!room) return refuse(response, 404, 'M_NOT_FOUND');
			room.markedUnread = JSON.parse(String(await body(request))).unread;
			return json(response, 200, {});
		}

		const found = what === 'rooms' ? pretend.rooms.find((r) => r.id === id) : undefined;
		if (!found) return refuse(response, 404, 'M_NOT_FOUND');

		if (method === 'GET' && action === 'state') return json(response, 200, found.state);
		if (method === 'GET' && action === 'messages') {
			// Only backwards, as history is read. `from` counts from the oldest, so it stays good.
			const limit = Number(url.searchParams.get('limit') ?? 10);
			const end = Number(url.searchParams.get('from') ?? found.timeline.length);
			const start = Math.max(0, end - limit);
			return json(response, 200, {
				chunk: found.timeline.slice(start, end).reverse(),
				start: String(end),
				...(start > 0 && { end: String(start) })
			});
		}
		if (method === 'GET' && (action === 'event' || action === 'relations')) {
			const target = found.timeline.find((e) => e.event_id === first);
			if (!target) return refuse(response, 404, 'M_NOT_FOUND');
			if (action === 'event') return json(response, 200, target);
			const chunk = found.timeline.filter(
				(e) => (e.content['m.relates_to'] as { event_id?: string })?.event_id === first
			);
			return json(response, 200, { chunk: chunk.reverse() });
		}

		if (method === 'POST' && action === 'read_markers') {
			found.readUpTo = JSON.parse(String(await body(request)))['m.read'];
			return json(response, 200, {});
		}
		if (method === 'PUT' && (action === 'send' || action === 'redact')) {
			// send/{type}/{txnId}, or redact/{eventId}/{txnId}
			const key = `${found.id} ${action} ${first} ${second}`;
			const content = JSON.parse((await body(request)).toString() || '{}');
			let added = transactions.get(key);
			if (!added) {
				const type = action === 'send' ? first : 'm.room.redaction';
				const next = event(type, ME, content, new Date(), {
					...(action === 'redact' && { redacts: first })
				});
				if (action === 'redact') {
					const gone = found.timeline.find((e) => e.event_id === first);
					if (gone) {
						gone.content = {};
						gone.unsigned = { redacted_because: {} };
					}
				}
				added = next.event_id;
				transactions.set(key, added);
				sent.push({ roomId: found.id, type, content });
				arrive(found.id, next);
			}
			if (behaviour.dropSend) return response.destroy();
			if (behaviour.sendAnswer) return refuse(response, behaviour.sendAnswer, 'M_UNKNOWN');
			return json(response, 200, { event_id: added });
		}

		return refuse(response, 404, 'M_UNRECOGNIZED');
	}

	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	const { port } = server.address() as AddressInfo;

	return {
		url: `http://127.0.0.1:${port}`,
		token,
		provisioningSecret,
		pretend,
		behaviour,
		asked,
		sent,
		uploads,
		started,
		typed,
		/** You scan the code, or type it into your phone. */
		scan() {
			for (const done of scans) done();
			scans.clear();
		},
		arrive,
		/** What the bridge says became of a message sent through it. */
		report(roomId: string, eventId: string, status: 'SUCCESS' | 'FAIL_PERMANENT') {
			arrive(
				roomId,
				event(
					'com.beeper.message_send_status',
					BOT,
					{ status, 'm.relates_to': { rel_type: 'm.reference', event_id: eventId } },
					new Date()
				)
			);
		},
		close: () =>
			new Promise<void>((resolve) => {
				for (const wake of waiting) wake();
				server.closeAllConnections();
				server.close(() => resolve());
			})
	};
}

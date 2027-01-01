/**
 * The only way Yapiba reads from Beeper: `GET` requests to where the owner's Beeper is (`address.ts`). Nothing here can
 * send or mark read. A file is fetched only when a screen shows it. Errors never carry what
 * Beeper answered, so no message text can reach a log.
 */
import { BackendError } from '../backend/index.ts';
import { addressAt, reach, REFUSED } from './address.ts';

export type BeeperAccount = {
	accountID: string;
	network?: string;
	bridge?: { type?: string; provider?: string };
	/** How the connection is doing: connected, connecting, backfilling, and others. */
	status?: string;
};

export type BeeperUser = {
	id: string;
	fullName?: string;
	username?: string;
	phoneNumber?: string;
	isSelf?: boolean;
};

export type BeeperChat = {
	id: string;
	accountID: string;
	type: 'single' | 'group';
	title?: string;
	lastActivity?: string;
	unreadCount?: number;
	/** What this chat accepts. A kind of file that is not listed is refused. */
	capabilities?: {
		attachments?: Record<string, { mimeTypes?: Record<string, number>; maxDuration?: number }>;
	};
	participants?: { items?: BeeperUser[] };
};

export type BeeperAttachment = {
	id?: string;
	type?: string;
	fileName?: string;
	mimeType?: string;
	fileSize?: number;
	size?: { width?: number; height?: number };
	duration?: number;
	srcURL?: string;
	posterImg?: string;
	isGif?: boolean;
	isSticker?: boolean;
	isVoiceNote?: boolean;
};

export type BeeperMessage = {
	id: string;
	senderID?: string;
	senderName?: string;
	isSender?: boolean;
	timestamp: string;
	sortKey?: string;
	type?: string;
	text?: string;
	editedTimestamp?: string;
	isDeleted?: boolean;
	/** Read receipt state, when the network reports it: true, a time, or who has seen it. */
	seen?: boolean | string | Record<string, boolean | string>;
	/** How the send went, and to whom it was delivered, when the bridge reports it. */
	sendStatus?: { status?: string; deliveredToUsers?: string[] };
	/** The message this one answers. */
	linkedMessageID?: string;
	isHidden?: boolean;
	reactions?: { reactionKey?: string; participantID?: string }[];
	attachments?: BeeperAttachment[];
};

export type Page<T> = { items?: T[]; hasMore?: boolean; oldestCursor?: string | null };

export type BeeperApi = {
	accounts(): Promise<BeeperAccount[]>;
	chats(cursor?: string): Promise<Page<BeeperChat>>;
	/** One chat, shaped as in the list. */
	chat(chatId: string): Promise<BeeperChat>;
	/** An account's contact list, a page at a time. */
	contacts(accountId: string, cursor?: string): Promise<Page<BeeperUser>>;
	/** People on one network matching a name, number or username. */
	search?(accountId: string, query: string): Promise<{ items?: BeeperUser[] }>;
	/** Newest first page without a cursor; older ones with one. */
	messages(chatId: string, cursor?: string): Promise<Page<BeeperMessage>>;
	message(chatId: string, messageId: string): Promise<BeeperMessage>;
	/** A file Beeper holds, streamed. `range` asks for part of it, for seeking. */
	asset(url: string, range?: string): Promise<Response>;
};

/** The only addresses Beeper is asked to serve. */
const ASSET = /^(mxc|localmxc|file):\/\//;

/** A `BackendError` from Beeper. */
export class BeeperError extends BackendError {}

/** `at` is a port on this computer, or an address (`address.ts`). */
export function beeperApi(token: string, at: number | string = 23373): BeeperApi {
	const base = addressAt(at);

	/** `patience` is how long to wait for an answer to begin. */
	async function request(
		path: string,
		query: Record<string, string | undefined>,
		headers: Record<string, string> = {}
	) {
		const url = new URL(path, base);
		if (url.origin !== base) throw new BeeperError('Refused an unexpected Beeper address.', true);
		for (const [name, value] of Object.entries(query)) {
			if (value !== undefined) url.searchParams.set(name, value);
		}
		const allowed = await reach(base);
		if (allowed === 'refused') throw new BeeperError(REFUSED, true);
		if (allowed === 'unknown') {
			throw new BeeperError('Beeper did not answer. Is it open, with its API on?', true, 'down');
		}
		const waiting = new AbortController();
		const timer = setTimeout(() => waiting.abort(), 60_000);
		let response: Response;
		try {
			response = await fetch(url, {
				method: 'GET',
				redirect: 'error',
				headers: { ...headers, Authorization: `Bearer ${token}` },
				signal: waiting.signal
			});
		} catch {
			clearTimeout(timer);
			throw new BeeperError('Beeper did not answer. Is it open, with its API on?', true, 'down');
		}
		if (response.status === 401 || response.status === 403) {
			clearTimeout(timer);
			throw new BeeperError('Beeper did not accept the token. It may have expired.', true, 'token');
		}
		return { response, done: () => clearTimeout(timer) };
	}

	async function get<T>(path: string, query: Record<string, string | undefined> = {}) {
		const { response, done } = await request(path, query);
		try {
			if (!response.ok) throw new BeeperError(`Beeper answered ${response.status}.`);
			return (await response.json()) as T;
		} catch (error) {
			if (error instanceof BeeperError) throw error;
			throw new BeeperError('Beeper sent an unreadable answer.');
		} finally {
			done();
		}
	}

	return {
		accounts: () => get('/v1/accounts'),
		chats: (cursor) => get('/v1/chats', { cursor, limit: '200' }),
		// As many members as the list names, so both see the same chat.
		chat: (chatId) => get(`/v1/chats/${encodeURIComponent(chatId)}`, { maxParticipantCount: '20' }),
		contacts: (accountId, cursor) =>
			get(`/v1/accounts/${encodeURIComponent(accountId)}/contacts/list`, {
				cursor,
				direction: cursor ? 'before' : undefined,
				limit: '200'
			}),
		search: (accountId, query) =>
			get(`/v1/accounts/${encodeURIComponent(accountId)}/contacts`, { query }),
		messages: (chatId, cursor) =>
			get(`/v1/chats/${encodeURIComponent(chatId)}/messages`, {
				cursor,
				direction: cursor ? 'before' : undefined
			}),
		message: (chatId, messageId) =>
			get(`/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`),
		async asset(url, range) {
			if (!ASSET.test(url)) throw new BeeperError('Beeper does not hold that file.');
			// Avoid upstream gzip on media streams so Content-Length and byte ranges stay intact.
			const headers: Record<string, string> = {
				'Accept-Encoding': 'identity',
				...(range ? { Range: range } : {})
			};
			const { response, done } = await request('/v1/assets/serve', { url }, headers);
			// A long video may take as long as it likes once it has started.
			done();
			if (!response.ok) {
				await response.body?.cancel();
				throw new BeeperError(`Beeper answered ${response.status}.`);
			}
			return response;
		}
	};
}

/**
 * Matrix as something to read from. It only reads (`api.ts`): no read receipt is sent, and
 * listening asks to be shown as offline.
 */
import { channelForAccount } from '../../channels.ts';
import { voiceSeconds } from '../../voice.ts';
import {
	BackendError,
	type AccountHealth,
	type BackendChat,
	type BackendPerson,
	type LiveHandlers,
	type MessageReader
} from '../backend/index.ts';
import { matrixApi } from './api.ts';
import type { MatrixConfig } from './config.ts';
import {
	isChatter,
	isMessage,
	messageOf,
	relatesTo,
	SEND_STATUS,
	type MatrixEvent,
	type Room
} from './events.ts';
import { listen } from './live.ts';

const PAGE = 50;
/** How far one page may reach for a message that was reacted to, edited or removed later. */
const MOST_PAGES = 5;
/** How many requests to have under way at once. */
const AT_ONCE = 8;
/** How long a person's profile is believed. */
const PROFILE_FOR = 10 * 60_000;

type Events = { events?: MatrixEvent[] };
export type SyncRoom = {
	state?: Events;
	timeline?: Events;
	ephemeral?: Events;
	account_data?: Events;
	unread_notifications?: { notification_count?: number };
};
export type Sync = { next_batch: string; rooms?: { join?: Record<string, SyncRoom> } };

type BridgeInfo = {
	bridgebot?: string;
	protocol?: { id?: string; displayname?: string };
	channel?: { 'fi.mau.receiver'?: string };
	'com.beeper.room_type'?: string;
	'com.beeper.room_type.v2'?: string;
};

/** What the bridge says the room accepts. */
type RoomFeatures = {
	file?: Record<string, { mime_types?: Record<string, number>; max_duration?: number }>;
};

const profiles = new Map<string, { at: number; numbers: string[] }>();

async function each<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
	const done: R[] = [];
	for (let i = 0; i < items.length; i += AT_ONCE) {
		done.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(work))));
	}
	return done;
}

/** The message an event changes, when it is not one itself. */
function targetOf(event: MatrixEvent) {
	if (event.type === 'm.room.redaction') {
		return event.redacts ?? (event.content.redacts as string | undefined);
	}
	const { rel_type, event_id } = relatesTo(event);
	const changes =
		event.type === 'm.reaction' || event.type === SEND_STATUS || rel_type === 'm.replace';
	return changes ? event_id : undefined;
}

let asked = 0;
/**
 * Synapse answers a repeated first sync from a cache for some minutes, which would show a chat as
 * it was. The wait means nothing on a first sync, so changing it makes each request a new one.
 */
export const unrepeated = () => (Date.now() % 1_000_000) * 100 + (asked++ % 100);

const path = (roomId: string) => `/v3/rooms/${encodeURIComponent(roomId)}`;

const snapshotFilter = (rooms?: string[]) =>
	JSON.stringify({
		presence: { types: [] },
		account_data: { types: [] },
		room: {
			...(rooms && { rooms }),
			state: { lazy_load_members: false },
			timeline: { limit: 30 },
			ephemeral: { types: ['m.receipt'] },
			account_data: { types: ['m.marked_unread'] }
		}
	});

/** The words for a bridge login's state. Anything unknown needs you. */
export function bridgeState(word: string | undefined): AccountHealth['state'] {
	if (word === 'CONNECTED') return 'ok';
	return ['CONNECTING', 'BACKFILLING', 'TRANSIENT_DISCONNECT', 'STARTING'].includes(word ?? '')
		? 'working'
		: 'attention';
}

const WORDS = {
	ok: 'Connected.',
	working: 'Catching up. This can take a while.',
	attention: 'This one needs you to sign in again.'
} as const;

export function matrixReader(config: MatrixConfig): MessageReader {
	const api = matrixApi(config);
	let myId: Promise<string> | undefined;
	const me = () =>
		(myId ??= api.get<{ user_id: string }>('/v3/account/whoami').then((found) => found.user_id));

	/** What is known of each room's people, for reading its messages. */
	const rooms = new Map<string, Room>();

	async function numbersOf(userId: string) {
		const key = `${config.url} ${userId}`;
		const had = profiles.get(key);
		if (had && Date.now() - had.at < PROFILE_FOR) return had.numbers;
		let found: Record<string, unknown> = {};
		try {
			found = await api.get(`/v3/profile/${encodeURIComponent(userId)}`);
		} catch (error) {
			if (!(error instanceof BackendError) || error.fatal) throw error;
		}
		const identifiers = found['com.beeper.bridge.identifiers'];
		const numbers = (Array.isArray(identifiers) ? identifiers : []).flatMap((id) =>
			typeof id === 'string' && id.startsWith('tel:') ? [id.slice(4)] : []
		);
		profiles.set(key, { at: Date.now(), numbers });
		return numbers;
	}

	/** A chat a bridge made, or nothing for a space, the bot's own room and the like. */
	async function describe(roomId: string, state: MatrixEvent[], own: string) {
		const of = (type: string) =>
			state.find((e) => e.type === type && e.state_key !== undefined)?.content;
		const bridge = state.find((e) => e.type === 'm.bridge')?.content as BridgeInfo | undefined;
		const network = bridge?.protocol?.id;
		if (!bridge || !network || of('m.room.create')?.type === 'm.space') return undefined;

		const receiver = bridge.channel?.['fi.mau.receiver'];
		const mine = new Set([own]);
		const names = new Map<string, string>();
		const members = state.filter(
			(e) =>
				e.type === 'm.room.member' &&
				e.state_key !== own &&
				e.state_key !== bridge.bridgebot &&
				['join', 'invite'].includes(e.content.membership as string)
		);
		const people = await each(members, async (member): Promise<BackendPerson | undefined> => {
			const id = member.state_key!;
			const fullName = String(member.content.displayname ?? '').replace(/ \(WA\)$/, '');
			const [phoneNumber] = await numbersOf(id);
			// The bridge's copy of you, told by your own number.
			if (receiver && phoneNumber === `+${receiver}`) {
				mine.add(id);
				return undefined;
			}
			names.set(id, fullName);
			return { id, fullName, phoneNumber };
		});
		const others = people.filter((p) => !!p);
		const room: Room = { mine, me: own, bot: bridge.bridgebot, names };
		rooms.set(roomId, room);
		const type = bridge['com.beeper.room_type.v2'] ?? bridge['com.beeper.room_type'];
		const features = of('com.beeper.room_features') as RoomFeatures | undefined;
		const voice = features?.file?.['org.matrix.msc3245.voice'];
		return {
			room,
			chat: {
				voiceSeconds: voiceSeconds(voice?.mime_types, voice?.max_duration),
				id: roomId,
				accountId: `matrix:${network}`,
				type: type === 'dm' ? ('single' as const) : ('group' as const),
				title: String(of('m.room.name')?.name ?? others[0]?.fullName ?? '').replace(/ \(WA\)$/, ''),
				participants: [{ id: own, isSelf: true }, ...others]
			},
			network: { id: network, name: bridge.protocol?.displayname || network }
		};
	}

	/**
	 * How many of theirs you have not read, from your read receipt and your own last message. The
	 * server's count is used only to cap it where neither says anything: on its own it was far
	 * off in the trial.
	 */
	function unread(found: SyncRoom, events: MatrixEvent[], room: Room) {
		let read = 0;
		for (const event of events) {
			if (isMessage(event) && room.mine.has(event.sender)) {
				read = Math.max(read, event.origin_server_ts);
			}
		}
		for (const receipt of found.ephemeral?.events ?? []) {
			const content = receipt.content as Record<
				string,
				Record<string, Record<string, { ts?: number }>>
			>;
			for (const [eventId, kinds] of Object.entries(content)) {
				const at = kinds['m.read']?.[room.me] ?? kinds['m.read.private']?.[room.me];
				if (!at) continue;
				const target = events.find((e) => e.event_id === eventId);
				read = Math.max(read, target?.origin_server_ts ?? at.ts ?? 0);
			}
		}
		const theirs = events.filter(
			(e) =>
				isMessage(e) &&
				!room.mine.has(e.sender) &&
				!isChatter(e, room.bot) &&
				e.origin_server_ts > read
		).length;
		const marked = found.account_data?.events?.some((e) => e.content.unread === true);
		const count = read
			? theirs
			: Math.min(theirs, found.unread_notifications?.notification_count ?? 0);
		return marked ? Math.max(count, 1) : count;
	}

	async function snapshot(only?: string[]) {
		const own = await me();
		const sync = await api.get<Sync>('/v3/sync', {
			timeout: unrepeated(),
			set_presence: 'offline',
			filter: snapshotFilter(only)
		});
		const found = [];
		for (const [roomId, data] of Object.entries(sync.rooms?.join ?? {})) {
			const events = data.timeline?.events ?? [];
			// State that changed within the timeline is only there.
			const state = new Map(
				[...(data.state?.events ?? []), ...events.filter((e) => e.state_key !== undefined)].map(
					(e) => [`${e.type} ${e.state_key}`, e]
				)
			);
			const described = await describe(roomId, [...state.values()], own);
			if (!described) continue;
			const { chat, room, network } = described;
			const spoken = events.filter((e) => isMessage(e) && !isChatter(e, room.bot));
			const last = Math.max(0, ...(spoken.length ? spoken : events).map((e) => e.origin_server_ts));
			found.push({
				network,
				chat: {
					...chat,
					lastActivity: last ? new Date(last).toISOString() : undefined,
					unreadCount: unread(data, events, room)
				} satisfies BackendChat
			});
		}
		return found;
	}

	let all: ReturnType<typeof snapshot> | undefined;
	const everything = () =>
		(all ??= snapshot().catch((error) => {
			all = undefined;
			throw error;
		}));

	async function roomOf(roomId: string) {
		if (!rooms.has(roomId)) {
			const state = await api.get<MatrixEvent[]>(`${path(roomId)}/state`);
			await describe(roomId, state, await me());
		}
		const room = rooms.get(roomId);
		if (!room) throw new BackendError('That is not a chat.');
		return room;
	}

	const event = (roomId: string, id: string) =>
		api.get<MatrixEvent>(`${path(roomId)}/event/${encodeURIComponent(id)}`);

	/** Edits, reactions and reports for one message. */
	const relatedTo = async (roomId: string, id: string) =>
		(
			await api.get<{ chunk: MatrixEvent[] }>(
				`/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(id)}`,
				{ limit: 100 }
			)
		).chunk;

	async function complete(roomId: string, found: MatrixEvent, room: Room) {
		const related = found.unsigned?.redacted_because ? [] : await relatedTo(roomId, found.event_id);
		return messageOf(found, related, room);
	}

	/** Each account, from the rooms and from each bridge that was given. */
	async function accounts(): Promise<AccountHealth[]> {
		const found = new Map<string, AccountHealth>();
		const add = (id: string, name: string, state: AccountHealth['state'], status?: string) => {
			const channel = channelForAccount({ network: name, bridge: { type: id } });
			if (!channel) return;
			found.set(id, {
				accountId: `matrix:${id}`,
				network: name,
				channel,
				state,
				text: WORDS[state],
				...(status && { status })
			});
		};
		for (const { network } of await everything()) add(network.id, network.name, 'ok');
		if (config.secret) {
			const own = await me();
			for (const bridge of config.bridges) {
				type Whoami = {
					network?: { displayname?: string; network_id?: string };
					logins?: { state?: { state_event?: string } }[];
				};
				const name = found.get(bridge.network)?.network ?? bridge.network;
				try {
					const told = await api.bridge<Whoami>(bridge, own);
					const words = (told.logins ?? []).map((l) => l.state?.state_event);
					// One login doing well is enough to read by.
					const word = words.find((w) => w === 'CONNECTED') ?? words[0] ?? 'LOGGED_OUT';
					add(bridge.network, told.network?.displayname ?? name, bridgeState(word), word);
				} catch (error) {
					if (!(error instanceof BackendError)) throw error;
					add(bridge.network, name, 'attention', 'UNREACHABLE');
				}
			}
		}
		return [...found.values()];
	}

	return {
		id: 'matrix',
		async health() {
			try {
				await me();
				return { state: 'ok', text: 'Connected.', accounts: await accounts() };
			} catch (error) {
				myId = undefined;
				const reason = error instanceof BackendError ? error.reason : undefined;
				if (reason === 'token') {
					return {
						state: 'token',
						text: 'Yapiba’s access to your Matrix server has stopped working.',
						accounts: []
					};
				}
				return reason === 'down'
					? {
							state: 'down',
							text: 'Your Matrix server is not answering. Messages will catch up.',
							accounts: []
						}
					: {
							state: 'trouble',
							text: 'Your Matrix server gave an answer that could not be used.',
							accounts: []
						};
			}
		},
		accounts: async () => (await accounts()).map(({ text: _, ...account }) => account),
		chats: async () => ({ chats: (await everything()).map((found) => found.chat) }),
		async chat(chatId) {
			const [found] = await snapshot([chatId]);
			if (found?.chat.id !== chatId) throw new BackendError('That is not a chat.');
			return found.chat;
		},
		async contacts(accountId) {
			const people = (await everything())
				.filter((found) => found.chat.accountId === accountId)
				.flatMap((found) => found.chat.participants.filter((p) => p.phoneNumber));
			return { people };
		},
		/**
		 * A page is always one unbroken stretch of the chat: ingest takes its oldest message as how
		 * far back it reaches. So an older message something happened to is reached by reading on,
		 * never picked out by itself.
		 */
		async messages(chatId, older) {
			const room = await roomOf(chatId);
			const events: MatrixEvent[] = [];
			let from = older;
			let end: string | undefined;
			for (let pages = 0; pages < MOST_PAGES; pages++) {
				const page = await api.get<{ chunk: MatrixEvent[]; end?: string }>(
					`${path(chatId)}/messages`,
					{ dir: 'b', limit: PAGE, from }
				);
				events.push(...page.chunk);
				end = page.chunk.length ? page.end : undefined;
				from = end;
				const here = new Set(events.filter(isMessage).map((e) => e.event_id));
				if (!end || (here.size && events.every((e) => here.has(targetOf(e) ?? [...here][0])))) {
					break;
				}
			}
			return {
				messages: await each(events.filter(isMessage), (e) => complete(chatId, e, room)),
				more: !!end,
				older: end
			};
		},
		async message(chatId, messageId) {
			const room = await roomOf(chatId);
			return complete(chatId, await event(chatId, messageId), room);
		},
		async file(ref, range) {
			const found = /^mxc:\/\/([A-Za-z0-9.:[\]-]+)\/([A-Za-z0-9_=-]+)$/.exec(ref);
			if (!found) throw new BackendError('Your Matrix server does not hold that file.');
			return api.media(found[1], found[2], range);
		},
		live: (handlers: LiveHandlers) => listen(api, me, handlers)
	};
}

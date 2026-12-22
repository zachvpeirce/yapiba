/** Turns Matrix events, as mautrix bridges write them, into Yapiba's shapes. */
import type { StoredAttachment } from '../../types.ts';
import type { BackendMessage } from '../backend/index.ts';

export type MatrixEvent = {
	event_id: string;
	type: string;
	sender: string;
	origin_server_ts: number;
	state_key?: string;
	redacts?: string;
	content: Record<string, unknown>;
	unsigned?: { redacted_because?: unknown };
};

type Relates = {
	rel_type?: string;
	event_id?: string;
	key?: string;
	'm.in_reply_to'?: { event_id?: string };
};

export const relatesTo = (event: MatrixEvent) => (event.content['m.relates_to'] ?? {}) as Relates;

export const SEND_STATUS = 'com.beeper.message_send_status';

const string = (value: unknown) => (typeof value === 'string' ? value.replaceAll('\0', '') : '');
const number = (value: unknown) => (typeof value === 'number' ? value : undefined);

/** A message of its own, not an edit of another. */
export const isMessage = (event: MatrixEvent) =>
	(event.type === 'm.room.message' || event.type === 'm.sticker') &&
	relatesTo(event).rel_type !== 'm.replace';

/**
 * The bridge's own chatter, never something the other person said. Other notices stand for
 * real messages (view once, a kind it cannot show, a call), so they stay.
 */
export function isChatter(event: MatrixEvent, bot?: string) {
	if (event.content.msgtype !== 'm.notice') return false;
	const action = event.content['com.beeper.action_message'] as { type?: string } | undefined;
	return (
		event.sender === bot ||
		action?.type === 'disappearing_timer' ||
		/disappearing message/i.test(string(event.content.body))
	);
}

/** Drops the quoted copy of the message answered, which some clients put before the reply. */
const withoutQuote = (body: string) =>
	body.startsWith('> <') ? body.replace(/^(> .*\n)+\n?/, '') : body;

const MEDIA: Record<string, string> = {
	'm.image': 'img',
	'm.video': 'video',
	'm.audio': 'audio',
	'm.file': 'unknown'
};

function contentOf(event: MatrixEvent, content: Record<string, unknown>) {
	const body = string(content.body);
	const sticker = event.type === 'm.sticker';
	const type = sticker ? 'img' : MEDIA[string(content.msgtype)];
	if (!type) {
		const place = string(content.geo_uri).replace(/^geo:/, '').split(';')[0];
		return { text: [withoutQuote(body), place].filter(Boolean).join('\n'), attachments: [] };
	}
	const info = (content.info ?? {}) as Record<string, unknown>;
	const url = string(content.url);
	// With a file name of its own, the body is a caption.
	const name = string(content.filename) || body;
	const millis = number(info.duration);
	const attachment: StoredAttachment = {
		type,
		name: name || undefined,
		mimeType: string(info.mimetype) || undefined,
		bytes: number(info.size),
		width: number(info.w),
		height: number(info.h),
		seconds: millis === undefined ? undefined : millis / 1000,
		sticker: sticker || undefined,
		voice: !!content['org.matrix.msc3245.voice'] || undefined,
		id: url || undefined,
		url: url || undefined
	};
	return {
		text: !sticker && content.filename && body !== name ? withoutQuote(body) : '',
		attachments: [attachment]
	};
}

const latest = (events: MatrixEvent[]) =>
	events.sort((a, b) => a.origin_server_ts - b.origin_server_ts).at(-1);

export type Room = {
	/** Ids that are you: your account, and the bridge's copy of you where there is one. */
	mine: Set<string>;
	me: string;
	bot?: string;
	names: Map<string, string>;
};

/** One message with everything that has since happened to it. */
export function messageOf(event: MatrixEvent, related: MatrixEvent[], room: Room): BackendMessage {
	const who = (id: string) => (room.mine.has(id) ? room.me : id);
	const deleted = !!event.unsigned?.redacted_because;
	const edit = latest(
		related.filter(
			(e) =>
				relatesTo(e).rel_type === 'm.replace' &&
				e.sender === event.sender &&
				!e.unsigned?.redacted_because
		)
	);
	const content = (edit?.content['m.new_content'] as Record<string, unknown>) ?? event.content;
	const status = latest(related.filter((e) => e.type === SEND_STATUS))?.content;
	const fromMe = room.mine.has(event.sender);
	return {
		id: event.event_id,
		senderId: who(event.sender),
		senderName: room.names.get(event.sender),
		fromMe,
		at: new Date(event.origin_server_ts),
		...(deleted ? { text: '', attachments: [] } : contentOf(event, content)),
		reaction: false,
		reactions: related.flatMap((e) => {
			const { rel_type, key } = relatesTo(e);
			return e.type === 'm.reaction' && rel_type === 'm.annotation' && key
				? [{ key, senderId: who(e.sender) }]
				: [];
		}),
		replyToId: relatesTo(event)['m.in_reply_to']?.event_id,
		edited: !!edit,
		deleted,
		hidden: isChatter(event, room.bot),
		...(fromMe &&
			status && {
				sendStatus: {
					status: string(status.status),
					deliveredToUsers: status.delivered_to_users as string[] | undefined
				}
			})
	};
}

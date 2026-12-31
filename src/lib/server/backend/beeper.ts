/**
 * Beeper as a message backend. The HTTP calls stay in `server/beeper/`: reading uses only `GET`
 * (`api.ts`), and `send.ts` is still the only code that can make Beeper send. This turns what
 * Beeper answers into the shapes of `index.ts`.
 */
import type { StoredAttachment } from '../../types.ts';
import { voiceSeconds } from '../../voice.ts';
import {
	beeperApi,
	BeeperError,
	type BeeperApi,
	type BeeperAttachment,
	type BeeperChat,
	type BeeperMessage
} from '../beeper/api.ts';
import { beeperHealth, summariseAccounts } from '../beeper/health.ts';
import { listen } from '../beeper/live.ts';
import { beeperSender } from '../beeper/send.ts';
import { beeperTokenStatus, resolveReadToken, resolveSendToken } from '../beeper/token.ts';
import type { BackendChat, BackendMessage, MessageBackend, MessageReader } from './index.ts';

/** Postgres refuses a zero byte, which would leave that chat failing for good. */
const clean = (text = '') => text.replaceAll('\0', '');

const CODES: Record<string, string> = {
	quot: '"',
	apos: "'",
	'#39': "'",
	'#x27': "'",
	lt: '<',
	gt: '>',
	amp: '&'
};

/**
 * Beeper hands some message text over with HTML's codes for these characters. Read once, so a
 * code someone really typed survives. The result is still shown as text, never as HTML.
 */
const plain = (text?: string) =>
	clean(text).replace(/&(quot|apos|#39|#x27|lt|gt|amp);/g, (_, code: string) => CODES[code]);

export const attachmentOf = (a: BeeperAttachment): StoredAttachment => ({
	type: a.type ?? 'unknown',
	name: a.fileName && clean(a.fileName),
	mimeType: a.mimeType,
	bytes: a.fileSize,
	width: a.size?.width,
	height: a.size?.height,
	seconds: a.duration,
	gif: a.isGif || undefined,
	sticker: a.isSticker || undefined,
	voice: a.isVoiceNote || undefined,
	id: a.id,
	url: a.srcURL,
	posterUrl: a.posterImg
});

const voiceOf = (c: BeeperChat) => {
	const takes = c.capabilities?.attachments?.['org.matrix.msc3245.voice'];
	return voiceSeconds(takes?.mimeTypes, takes?.maxDuration);
};

const chatOf = (c: BeeperChat): BackendChat => ({
	id: c.id,
	accountId: c.accountID,
	type: c.type,
	title: c.title,
	lastActivity: c.lastActivity,
	unreadCount: c.unreadCount,
	voiceSeconds: voiceOf(c),
	participants: c.participants?.items ?? []
});

export const messageOf = (m: BeeperMessage): BackendMessage => ({
	id: m.id,
	senderId: m.senderID,
	senderName: m.senderName,
	fromMe: !!m.isSender,
	at: new Date(m.timestamp),
	text: plain(m.text),
	reaction: m.type === 'REACTION',
	reactions: (m.reactions ?? []).flatMap((r) =>
		r.reactionKey ? [{ key: r.reactionKey, senderId: r.participantID }] : []
	),
	replyToId: m.linkedMessageID || undefined,
	edited: !!m.editedTimestamp,
	deleted: !!m.isDeleted,
	hidden: !!m.isHidden,
	attachments: (m.attachments ?? []).map(attachmentOf),
	seen: m.seen,
	sendStatus: m.sendStatus
});

/** Where to carry on from, going back. */
function olderThan(items: BeeperMessage[], cursor?: string | null) {
	if (cursor) return cursor;
	const oldest = [...items].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))[0];
	return oldest?.sortKey;
}

/** `at` is where to listen for changes; without it, as with a pretend API, nothing is heard. */
export function beeperReader(
	api: BeeperApi,
	at?: { token: string; address: string }
): MessageReader {
	return {
		id: 'beeper',
		health: () => beeperHealth(api),
		async accounts() {
			const { stored, shown } = summariseAccounts(await api.accounts());
			return shown.map(({ accountId, network, channel, state }, i) => ({
				accountId,
				network,
				channel,
				state,
				status: stored[i].status
			}));
		},
		async chats(cursor) {
			const page = await api.chats(cursor);
			return {
				chats: (page.items ?? []).map(chatOf),
				next: page.hasMore ? (page.oldestCursor ?? undefined) : undefined
			};
		},
		chat: async (chatId) => chatOf(await api.chat(chatId)),
		async contacts(accountId, cursor) {
			const page = await api.contacts(accountId, cursor);
			return {
				people: page.items ?? [],
				next: page.hasMore ? (page.oldestCursor ?? undefined) : undefined
			};
		},
		...(api.search && {
			find: async (accountId: string, query: string) =>
				((await api.search!(accountId, query)).items ?? []).slice(0, 20)
		}),
		async messages(chatId, older) {
			const page = await api.messages(chatId, older);
			const items = page.items ?? [];
			return {
				messages: items.map(messageOf),
				more: !!page.hasMore,
				older: olderThan(items, page.oldestCursor)
			};
		},
		message: async (chatId, messageId) => messageOf(await api.message(chatId, messageId)),
		file: (ref, range) => api.asset(ref, range),
		live(handlers) {
			if (!at) throw new BeeperError('There is no Beeper to listen to.', true);
			return listen(at.token, handlers, { address: at.address });
		}
	};
}

// Every chat stored before there was a second backend is Beeper's. Practice ones are nobody's.
const owns = (accountId: string) => accountId !== 'practice' && !accountId.startsWith('matrix:');

export const beeper: MessageBackend = {
	id: 'beeper',
	owns,
	connected: async (db, ownerId) => (await beeperTokenStatus(db, ownerId)).source !== 'none',
	async reader(db, ownerId) {
		const found = await resolveReadToken(db, ownerId);
		return found && beeperReader(beeperApi(found.token, found.address), found);
	},
	async sender(db, ownerId) {
		const found = await resolveSendToken(db, ownerId);
		return found && { ...beeperSender(found.token, found.address), owns, starts: owns };
	},
	async sendingReader(db, ownerId) {
		const found = await resolveSendToken(db, ownerId);
		return found && beeperReader(beeperApi(found.token, found.address), found);
	}
};

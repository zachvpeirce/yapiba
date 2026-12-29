/**
 * The only code that can make Matrix send. Called only from `server/outbox.ts`. One token reads
 * and sends, so this file being the only one that writes is what keeps reading from sending.
 * Errors never carry what the server answered.
 */
import { randomUUID } from 'node:crypto';
import { SendError, type MessageSender } from '../backend/index.ts';
import type { MatrixConfig } from './config.ts';
import { bridgeFor, matrixStart } from './create.ts';
import { relatesTo, SEND_STATUS, type MatrixEvent } from './events.ts';

export function matrixSender(config: MatrixConfig, patience = 30_000): MessageSender {
	async function call<T>(
		method: 'GET' | 'PUT' | 'POST',
		path: string,
		body?: BodyInit,
		type = 'application/json'
	): Promise<T> {
		let response: Response;
		try {
			response = await fetch(`${config.url}/_matrix${path}`, {
				method,
				redirect: 'error',
				headers: {
					Authorization: `Bearer ${config.token}`,
					...(body !== undefined && { 'content-type': type })
				},
				body,
				signal: AbortSignal.timeout(patience)
			});
		} catch (error) {
			// Nothing listening means nothing was handed over. A timeout or a lost line proves nothing.
			const code = (error as { cause?: { code?: string } }).cause?.code;
			if (code === 'ECONNREFUSED' || code === 'ENOTFOUND') {
				throw new SendError('Your Matrix server is not there.', true);
			}
			throw new SendError('Your Matrix server did not answer.', false);
		}
		if (!response.ok) {
			await response.body?.cancel();
			if (response.status === 401 || response.status === 403) {
				throw new SendError('Your Matrix server did not allow it.', true);
			}
			throw new SendError(`Your Matrix server answered ${response.status}.`, response.status < 500);
		}
		try {
			return (await response.json()) as T;
		} catch {
			throw new SendError('Your Matrix server sent an unreadable answer.', false);
		}
	}

	const room = (chatId: string) => `/client/v3/rooms/${encodeURIComponent(chatId)}`;

	/** The same transaction id put twice is one event. */
	async function put(chatId: string, type: string, txn: string, content: object) {
		const answer = await call<{ event_id?: string }>(
			'PUT',
			`${room(chatId)}/send/${type}/${encodeURIComponent(txn)}`,
			JSON.stringify(content)
		);
		if (!answer.event_id) {
			throw new SendError('Your Matrix server did not say what it did with it.', false);
		}
		return answer.event_id;
	}

	const related = async (chatId: string, eventId: string) =>
		(
			await call<{ chunk: MatrixEvent[] }>(
				'GET',
				`/client/v1/rooms/${encodeURIComponent(chatId)}/relations/${encodeURIComponent(eventId)}?limit=100`
			)
		).chunk;

	const whoami = async () =>
		(await call<{ user_id: string }>('GET', '/client/v3/account/whoami')).user_id;

	/** Your own "marked unread" flag on a room, which reading takes off. */
	async function flagUnread(chatId: string, unread: boolean) {
		const me = encodeURIComponent(await whoami());
		await call(
			'PUT',
			`/client/v3/user/${me}/rooms/${encodeURIComponent(chatId)}/account_data/m.marked_unread`,
			JSON.stringify({ unread })
		);
	}

	/** What each uploaded file is, for the message that carries it. */
	const sizes = new Map<string, number>();

	return {
		owns: (accountId) => accountId.startsWith('matrix:'),
		starts: (accountId) => !!bridgeFor(config, accountId),
		startChat: (chat) => matrixStart(config, whoami, chat, patience * 2),
		async upload({ name, mimeType, data }) {
			try {
				const answer = await call<{ content_uri?: string }>(
					'POST',
					`/media/v3/upload?filename=${encodeURIComponent(name)}`,
					data as BodyInit,
					mimeType
				);
				if (!answer.content_uri) throw new SendError('The file was not taken.', true);
				sizes.set(answer.content_uri, data.length);
				return answer.content_uri;
			} catch (error) {
				// No message has been asked for yet, so whatever happened, nothing went.
				const why = error instanceof SendError ? error.message : 'The file was not taken.';
				throw new SendError(why, true);
			}
		},
		async send(chatId, text, attachment, replyTo, key) {
			const kind = attachment?.mimeType.split('/')[0];
			const content = {
				...(attachment
					? {
							msgtype: ['image', 'video', 'audio'].includes(kind!) ? `m.${kind}` : 'm.file',
							// With words, the body is the caption.
							body: text || attachment.fileName,
							filename: attachment.fileName,
							url: attachment.uploadID,
							info: {
								mimetype: attachment.mimeType,
								size: sizes.get(attachment.uploadID),
								...(attachment.voice && { duration: Math.round(attachment.voice.seconds * 1000) })
							},
							// What marks audio as a voice message, for the bridges (MSC3245).
							...(attachment.voice && {
								'org.matrix.msc3245.voice': {},
								'org.matrix.msc1767.audio': {
									duration: Math.round(attachment.voice.seconds * 1000),
									waveform: attachment.voice.waveform
								}
							})
						}
					: { msgtype: 'm.text', body: text }),
				...(replyTo && { 'm.relates_to': { 'm.in_reply_to': { event_id: replyTo } } })
			};
			const eventId = await put(chatId, 'm.room.message', `yapiba-${key ?? randomUUID()}`, content);
			return { chatId, pendingId: eventId };
		},
		async markRead(chatId, messageId) {
			await call(
				'POST',
				`${room(chatId)}/read_markers`,
				JSON.stringify({ 'm.fully_read': messageId, 'm.read': messageId })
			);
			await flagUnread(chatId, false);
		},
		markUnread: (chatId) => flagUnread(chatId, true),
		async react(chatId, messageId, key, on) {
			const me = await whoami();
			const mine = (await related(chatId, messageId)).filter(
				(e) => e.type === 'm.reaction' && e.sender === me && relatesTo(e).key === key
			);
			if (on) {
				if (mine.length) return;
				// A new transaction each time: an old one would give back a reaction since taken off.
				await put(chatId, 'm.reaction', `yapiba-${randomUUID()}`, {
					'm.relates_to': { rel_type: 'm.annotation', event_id: messageId, key }
				});
				return;
			}
			for (const reaction of mine) {
				await call(
					'PUT',
					`${room(chatId)}/redact/${encodeURIComponent(reaction.event_id)}/yapiba-${randomUUID()}`,
					'{}'
				);
			}
		},
		/** The bridge reports on each message where `matrix.message_status_events` is on. */
		async check(chatId, pendingId) {
			const status = (await related(chatId, pendingId))
				.filter((e) => e.type === SEND_STATUS)
				.sort((a, b) => a.origin_server_ts - b.origin_server_ts)
				.at(-1)?.content.status;
			if (status === 'SUCCESS') return { state: 'sent', messageId: pendingId };
			if (status === 'FAIL_PERMANENT' || status === 'FAIL_RETRIABLE') return { state: 'failed' };
			return { state: 'sending' };
		}
	};
}

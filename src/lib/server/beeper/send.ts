/**
 * The only code that can make Beeper send. It has its own token, so reading (`api.ts`) can use
 * one that is not allowed to. Called only from `server/outbox.ts`, which a person's tap reaches
 * and an agent never does. Errors never carry what Beeper answered.
 */
import { SendError, type Attached, type MessageSender, type NewChat } from '../backend/index.ts';
import type { BeeperUser } from './api.ts';
import { addressAt, reach, REFUSED } from './address.ts';

export { SendError };
export type { Attached, SendState, Upload } from '../backend/index.ts';
export type BeeperSender = MessageSender;

type Status = 'SUCCESS' | 'PENDING' | 'FAIL_RETRIABLE' | 'FAIL_PERMANENT';

/** Beeper takes no waveform: it is told the kind and the length. */
const asBeeper = ({ voice, ...file }: Attached) => ({
	...file,
	...(voice && { type: 'voice-note', duration: voice.seconds })
});

/** `at` is a port on this computer, or an address (`address.ts`). */
export function beeperSender(
	token: string,
	at: number | string = 23373,
	patience = 30_000
): BeeperSender {
	const base = addressAt(at);

	async function call<T>(
		path: string,
		body?: object | FormData,
		wait = patience,
		method?: 'DELETE'
	): Promise<T> {
		const url = new URL(path, base);
		if (url.origin !== base) throw new SendError('Refused an unexpected Beeper address.', true);
		const allowed = await reach(base);
		if (allowed === 'refused') throw new SendError(REFUSED, true);
		if (allowed === 'unknown') throw new SendError('Beeper is not open.', true);
		const form = body instanceof FormData;
		let response: Response;
		try {
			response = await fetch(url, {
				method: method ?? (body ? 'POST' : 'GET'),
				redirect: 'error',
				headers: {
					Authorization: `Bearer ${token}`,
					...(body && !form && { 'content-type': 'application/json' })
				},
				body: form ? body : body && JSON.stringify(body),
				signal: AbortSignal.timeout(wait)
			});
		} catch (error) {
			// Nothing listening means nothing was handed over. A timeout proves nothing.
			const code = (error as { cause?: { code?: string } }).cause?.code;
			if (code === 'ECONNREFUSED') throw new SendError('Beeper is not open.', true);
			throw new SendError('Beeper did not answer in time.', false);
		}
		if (response.status === 401 || response.status === 403) {
			throw new SendError('Beeper did not allow it. Check the sending token.', true);
		}
		if (!response.ok) {
			throw new SendError(`Beeper answered ${response.status}.`, response.status < 500);
		}
		try {
			return (await response.json()) as T;
		} catch {
			throw new SendError('Beeper sent an unreadable answer.', false);
		}
	}

	/** The network's id for someone, only from a match on their number or username. */
	async function userId(accountId: string, who: NewChat['members'][number]) {
		const query = who.phone ?? `@${who.username}`;
		const { items = [] } = await call<{ items?: BeeperUser[] }>(
			`/v1/accounts/${encodeURIComponent(accountId)}/contacts?query=${encodeURIComponent(query)}`
		);
		const digits = (text = '') => text.replace(/\D/g, '');
		const found = items.find((u) =>
			who.phone
				? digits(u.phoneNumber) === digits(who.phone)
				: u.username?.replace(/^@/, '').toLowerCase() === who.username!.toLowerCase()
		);
		if (!found) throw new SendError(`Beeper did not find ${who.name} there.`, true);
		return found.id;
	}

	const messages = (chatId: string) => `/v1/chats/${encodeURIComponent(chatId)}/messages`;

	return {
		async startChat({ accountId, members, group, title }) {
			let body: object;
			let path = '/v1/chats/start';
			if (group) {
				const participantIDs: string[] = [];
				try {
					for (const who of members) participantIDs.push(await userId(accountId, who));
				} catch (error) {
					// Only looking: nothing has been made.
					const why = error instanceof SendError ? error.message : 'Beeper could not look.';
					throw new SendError(why, true);
				}
				path = '/v1/chats';
				body = { accountID: accountId, type: 'group', participantIDs, ...(title && { title }) };
			} else {
				const [{ phone, username }] = members;
				const user = phone ? { phoneNumber: phone } : { username };
				body = { accountID: accountId, user, allowInvite: false };
			}
			const answer = await call<{ id?: string; chatID?: string }>(path, body, patience * 2);
			const chatId = answer.id || answer.chatID;
			if (!chatId) throw new SendError('Beeper did not say what it did with it.', false);
			return { chatId };
		},
		async upload({ name, mimeType, data }) {
			const form = new FormData();
			form.set('file', new Blob([data as BlobPart], { type: mimeType }), name);
			form.set('fileName', name);
			form.set('mimeType', mimeType);
			try {
				const answer = await call<{ uploadID?: string; error?: string }>(
					'/v1/assets/upload',
					form,
					patience * 2
				);
				if (!answer.uploadID) throw new SendError('Beeper did not take the file.', true);
				return answer.uploadID;
			} catch (error) {
				// No message has been asked for yet, so whatever happened, nothing went.
				const why = error instanceof SendError ? error.message : 'Beeper did not take the file.';
				throw new SendError(why, true);
			}
		},
		async markRead(chatId, messageID) {
			await call(`/v1/chats/${encodeURIComponent(chatId)}/read`, { messageID });
		},
		async markUnread(chatId) {
			await call(`/v1/chats/${encodeURIComponent(chatId)}/unread`, {});
		},
		async react(chatId, messageId, key, on) {
			const one = `${messages(chatId)}/${encodeURIComponent(messageId)}/reactions`;
			const answer = on
				? await call<{ success?: boolean }>(one, { reactionKey: key })
				: await call<{ success?: boolean }>(
						`${one}/${encodeURIComponent(key)}`,
						undefined,
						patience,
						'DELETE'
					);
			if (answer.success !== true) throw new SendError('Beeper did not take the reaction.', false);
		},
		async send(chatId, text, attachment, replyTo) {
			const answer = await call<{ chatID?: string; pendingMessageID?: string }>(messages(chatId), {
				...(text && { text }),
				...(attachment && { attachment: asBeeper(attachment) }),
				...(replyTo && { replyToMessageID: replyTo })
			});
			if (!answer.pendingMessageID) {
				throw new SendError('Beeper did not say what it did with it.', false);
			}
			return { chatId: answer.chatID || chatId, pendingId: answer.pendingMessageID };
		},
		async check(chatId, pendingId) {
			const found = await call<{ id?: string; sendStatus?: { status?: Status } }>(
				`${messages(chatId)}/${encodeURIComponent(pendingId)}`
			);
			const status = found.sendStatus?.status;
			if (status === 'SUCCESS') return { state: 'sent', messageId: found.id };
			if (status === 'FAIL_PERMANENT' || status === 'FAIL_RETRIABLE') return { state: 'failed' };
			// A bridge that reports nothing leaves it unknown.
			return { state: 'sending' };
		}
	};
}

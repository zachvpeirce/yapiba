/**
 * Listens on Beeper's WebSocket, which Beeper calls experimental, and says which chats changed.
 * Only the kind of event and the chat id are looked at: what a message says is read the usual
 * way (`ingest.ts`), and nothing from an event is stored or logged. Beeper describes no replay,
 * so the timed read stays to fill gaps.
 */
import { addressAt, reach } from './address.ts';

export type LiveHandlers = {
	/** Something in this chat is new or different. */
	changed(chatId: string): void;
	/** Listening has started: anything could have happened while it was not. */
	connected(): void;
	disconnected?(): void;
};

export type Live = { close(): void };

/** A deleted chat is left alone, since nothing stored is ever removed. */
const WORTH_READING = ['chat.upserted', 'message.upserted', 'message.deleted'];
const LONGEST_WAIT = 60_000;
const ANSWER_WITHIN = 10_000;

/** Node's WebSocket takes headers; the browser type it is described by does not. */
const Socket = WebSocket as unknown as new (
	url: string,
	options: { headers: Record<string, string> }
) => WebSocket;

export function listen(
	token: string,
	handlers: LiveHandlers,
	{ port = 23373, address = addressAt(port), firstWait = 1000 } = {}
): Live {
	const url = `${address.replace(/^http/, 'ws')}/v1/ws`;
	let socket: WebSocket | undefined;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let wait = firstWait;
	let closed = false;

	/** Checked each time: a name may point somewhere else after a while. */
	async function connect() {
		const allowed = await reach(address);
		if (closed) return;
		if (allowed !== 'ok') return again();
		const here = new Socket(url, {
			headers: { Authorization: `Bearer ${token}` }
		});
		socket = here;
		let listening = false;
		let gone = false;
		const patience = setTimeout(drop, ANSWER_WITHIN);
		patience.unref?.();

		/** Once for each connection: a failed one may report an error, a close, or both. */
		function drop() {
			if (gone) return;
			gone = true;
			clearTimeout(patience);
			here.close();
			if (closed) return;
			if (listening) handlers.disconnected?.();
			again();
		}

		here.addEventListener('close', drop);
		here.addEventListener('error', drop);
		here.addEventListener('message', ({ data }) => {
			if (gone || closed) return;
			let event: { type?: unknown; chatID?: unknown };
			try {
				event = JSON.parse(String(data)) ?? {};
			} catch {
				return;
			}
			if (event.type === 'ready') {
				here.send(JSON.stringify({ type: 'subscriptions.set', requestID: 'all', chatIDs: ['*'] }));
			} else if (event.type === 'subscriptions.updated') {
				clearTimeout(patience);
				listening = true;
				wait = firstWait;
				handlers.connected();
			} else if (event.type === 'error') {
				drop();
			} else if (WORTH_READING.includes(event.type as string) && typeof event.chatID === 'string') {
				handlers.changed(event.chatID);
			}
		});
	}

	function again() {
		retry = setTimeout(connect, wait);
		retry.unref?.();
		wait = Math.min(wait * 2, LONGEST_WAIT);
	}

	connect();
	return {
		close() {
			closed = true;
			clearTimeout(retry);
			socket?.close();
		}
	};
}

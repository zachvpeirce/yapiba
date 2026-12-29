/**
 * Hears which chat changed, by waiting on `/sync`. Only says what to read: nothing in an
 * answer is kept.
 */
import { BackendError, type Live, type LiveHandlers } from '../backend/index.ts';
import type { MatrixApi } from './api.ts';
import { unrepeated, type Sync } from './reader.ts';

const filter = JSON.stringify({
	presence: { types: [] },
	account_data: { types: [] },
	room: {
		state: { types: [], lazy_load_members: true },
		timeline: { limit: 1 },
		ephemeral: { types: ['m.receipt'] },
		account_data: { types: ['m.marked_unread'] }
	}
});

export function listen(
	api: MatrixApi,
	me: () => Promise<string>,
	handlers: LiveHandlers,
	{ patience = 30_000, retry = 5000 } = {}
): Live {
	const closed = new AbortController();

	const pause = () =>
		new Promise<void>((done) => {
			const timer = setTimeout(done, retry);
			timer.unref();
			closed.signal.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
		});

	async function run() {
		let since: string | undefined;
		let heard = false;
		while (!closed.signal.aborted) {
			try {
				const own = await me();
				const sync = await api.get<Sync>(
					'/v3/sync',
					{ since, timeout: since ? patience : unrepeated(), filter, set_presence: 'offline' },
					closed.signal
				);
				if (closed.signal.aborted) return;
				if (!heard) {
					heard = true;
					handlers.connected();
				} else {
					for (const [roomId, room] of Object.entries(sync.rooms?.join ?? {})) {
						// Someone else reading changes nothing to fetch; your own reading does.
						const read = room.ephemeral?.events?.some((e) =>
							JSON.stringify(e.content).includes(own)
						);
						if (room.timeline?.events?.length || room.account_data?.events?.length || read) {
							handlers.changed(roomId);
						}
					}
				}
				since = sync.next_batch;
			} catch (error) {
				if (closed.signal.aborted) return;
				if (heard) handlers.disconnected?.();
				else {
					// Our own errors are in our own words. Anything else is only named.
					handlers.failed?.(
						error instanceof BackendError ? error.message : 'The server did not answer.'
					);
				}
				// What arrives meanwhile is still after `since`, so nothing is missed.
				heard = false;
				await pause();
			}
		}
	}

	void run();
	return { close: () => closed.abort() };
}

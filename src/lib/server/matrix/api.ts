/**
 * The only way Yapiba reads from Matrix: `GET` requests. Nothing here can send, react or mark
 * anything read. Errors never carry what the server answered, so no message text can reach a log.
 */
import { BackendError } from '../backend/index.ts';
import type { Bridge, MatrixConfig } from './config.ts';

export type Query = Record<string, string | number | undefined>;

export type MatrixApi = ReturnType<typeof matrixApi>;

export function matrixApi(config: MatrixConfig) {
	async function request(
		base: string,
		bearer: string,
		path: string,
		query: Query = {},
		headers: Record<string, string> = {},
		signal?: AbortSignal
	): Promise<{ response: Response; done: () => void }> {
		const url = new URL(base + path);
		for (const [name, value] of Object.entries(query)) {
			if (value !== undefined) url.searchParams.set(name, String(value));
		}
		for (let tries = 0; ; tries++) {
			const waiting = new AbortController();
			const timer = setTimeout(() => waiting.abort(), 90_000);
			const done = () => clearTimeout(timer);
			let response: Response;
			try {
				response = await fetch(url, {
					method: 'GET',
					redirect: 'error',
					headers: { ...headers, Authorization: `Bearer ${bearer}` },
					signal: signal ? AbortSignal.any([signal, waiting.signal]) : waiting.signal
				});
			} catch {
				done();
				throw new BackendError('Your Matrix server did not answer.', true, 'down');
			}
			// Reading twice is harmless, so a busy server is waited for.
			if (response.status === 429 && tries < 3) {
				const body = (await response.json().catch(() => ({}))) as { retry_after_ms?: number };
				done();
				await new Promise((next) =>
					setTimeout(next, Math.min(body.retry_after_ms ?? 1000, 10_000))
				);
				continue;
			}
			if (response.status === 401 || response.status === 403) {
				done();
				await response.body?.cancel();
				// A room that was left answers 403, which must not stop the run.
				const gone = response.status === 403 && path.includes('/rooms/');
				if (gone) throw new BackendError('Your Matrix server no longer shows that chat.');
				throw new BackendError('Your Matrix server did not accept the token.', true, 'token');
			}
			return { response, done };
		}
	}

	async function json<T>(
		base: string,
		bearer: string,
		path: string,
		query?: Query,
		signal?: AbortSignal
	): Promise<T> {
		const { response, done } = await request(base, bearer, path, query, {}, signal);
		try {
			if (!response.ok) {
				await response.body?.cancel();
				throw new BackendError(`Your Matrix server answered ${response.status}.`);
			}
			return (await response.json()) as T;
		} catch (error) {
			if (error instanceof BackendError) throw error;
			throw new BackendError('Your Matrix server sent an unreadable answer.');
		} finally {
			done();
		}
	}

	return {
		/** A client API path, from `/_matrix/client`. */
		get: <T>(path: string, query?: Query, signal?: AbortSignal) =>
			json<T>(config.url, config.token, `/_matrix/client${path}`, query, signal),
		async media(server: string, mediaId: string, range?: string) {
			const path = `/_matrix/client/v1/media/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`;
			const { response, done } = await request(
				config.url,
				config.token,
				path,
				{},
				{ 'Accept-Encoding': 'identity', ...(range && { Range: range }) }
			);
			// A long video may take as long as it likes once it has started.
			done();
			if (!response.ok) {
				await response.body?.cancel();
				throw new BackendError(`Your Matrix server answered ${response.status}.`);
			}
			return response;
		},
		/** How a bridge says its logins are doing. */
		bridge: <T>(bridge: Bridge, userId: string) =>
			json<T>(bridge.url, config.secret ?? '', '/_matrix/provision/v3/whoami', {
				user_id: userId
			})
	};
}

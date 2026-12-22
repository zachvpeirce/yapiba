/** An open screen is told here when to look again. See `server/feed.ts`. */
import { error } from '@sveltejs/kit';
import { can } from '#lib/server/access.ts';
import { watch } from '#lib/server/feed.ts';
import type { RequestHandler } from './$types';

/** Often enough that nothing in between gives up on a quiet connection. */
const PING = 25_000;

export const GET: RequestHandler = ({ locals }) => {
	if (!locals.user) error(401, 'Sign in first.');
	if (!can(locals.user, 'messaging')) error(403, 'You do not have access to that.');

	const encoder = new TextEncoder();
	let stop = () => {};
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			const write = (text: string) => controller.enqueue(encoder.encode(text));
			const timer = setInterval(() => write(': ping\n\n'), PING);
			timer.unref?.();
			const unwatch = watch({
				changed: () => write('data: changed\n\n'),
				end: () => {
					stop();
					controller.close();
				}
			});
			stop = () => {
				clearInterval(timer);
				unwatch();
			};
			write('retry: 5000\n\n');
		},
		cancel: () => stop()
	});

	return new Response(body, {
		headers: {
			'content-type': 'text/event-stream',
			'cache-control': 'no-cache',
			'x-accel-buffering': 'no'
		}
	});
};

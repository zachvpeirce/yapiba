/**
 * Shows notifications that arrive while Yapiba is closed (`server/push.ts` sends them), and
 * opens the chat on a tap. It caches nothing: personal data stays out of the browser's storage.
 */
/// <reference lib="webworker" />
import type { PushMessage } from '#lib/server/push.ts';

// The app's own types include the DOM, where `self` is a window.
const worker = self as unknown as ServiceWorkerGlobalScope;

worker.addEventListener('install', () => void worker.skipWaiting());
worker.addEventListener('activate', (event) => event.waitUntil(worker.clients.claim()));

async function show(message: Partial<PushMessage>) {
	const {
		title = 'Yapiba',
		body = 'New message',
		url = '/messages',
		tag,
		at = 0,
		keep = false
	} = message;
	// The open app may have shown this same message already: replace it without a second sound.
	const shown = tag ? await worker.registration.getNotifications({ tag }) : [];
	const again = shown.some((n) => (n.data?.at ?? 0) >= at);
	const windows = await worker.clients.matchAll({ type: 'window' });
	const options: NotificationOptions & { renotify?: boolean } = {
		body,
		tag,
		requireInteraction: keep,
		renotify: !!tag && !again,
		// While you are in the app, it makes its own sound.
		silent: windows.some((w) => w.focused),
		icon: '/icon-192.png',
		badge: '/badge-96.png',
		data: { url, at }
	};
	await worker.registration.showNotification(title, options);
}

worker.addEventListener('push', (event) => {
	let message: Partial<PushMessage> = {};
	try {
		message = event.data?.json() ?? {};
	} catch {
		// A browser must be shown something for every push, so the plain words are.
	}
	event.waitUntil(show(message));
});

async function openAt(path: unknown) {
	// Only ever a page of this app.
	const url = new URL(typeof path === 'string' ? path : '/messages', worker.location.origin);
	const target = url.origin === worker.location.origin ? url.href : worker.location.origin;
	const [open] = await worker.clients.matchAll({ type: 'window' });
	if (open) {
		try {
			await open.focus();
			if (await open.navigate(target)) return;
		} catch {
			// A window this worker does not control can not be moved: open another.
		}
	}
	await worker.clients.openWindow(target);
}

worker.addEventListener('notificationclick', (event) => {
	event.notification.close();
	event.waitUntil(openAt(event.notification.data?.url));
});

/**
 * Reactive client-side alert manager: tracks unread count for tab titles & nav badges,
 * plays synthesized Web Audio chimes, and fires browser desktop notifications on newly
 * arrived messages (including while the tab is hidden).
 */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import {
	DEFAULT_ALERT_PREFS,
	detectNewIncoming,
	changedElsewhere,
	devicePrefs,
	shouldAlert,
	type AlertPrefs,
	type DevicePrefs
} from './alerts.ts';
import { playAlertSound, unlockAudio } from './alertSound.ts';
import { displayName } from './contact.ts';
import type { InboxRow } from './inbox.ts';
import { askInbox, fresh } from './messages.svelte.ts';
import { data, person } from './store.svelte.ts';
import { offerUndo } from './undo.svelte.ts';

const STORAGE_KEY = 'yap:alerts:v1';
const FIRED_KEY = 'yap:alerts:fired:v1';

/** Cross-tab dedupe so multiple open tabs do not play duplicate chimes for the same message. */
function claimAlertKeys(keys: string[]): string[] {
	if (typeof localStorage === 'undefined' || !keys.length) return keys;
	try {
		const raw = localStorage.getItem(FIRED_KEY);
		const seen: string[] = raw ? JSON.parse(raw) : [];
		const seenSet = new Set(seen);
		const unclaimed = keys.filter((k) => !seenSet.has(k));
		if (unclaimed.length) {
			const updated = [...seen, ...unclaimed].slice(-40);
			localStorage.setItem(FIRED_KEY, JSON.stringify(updated));
		}
		return unclaimed;
	} catch {
		return keys;
	}
}

function loadPrefs(): AlertPrefs {
	if (typeof localStorage === 'undefined') return { ...DEFAULT_ALERT_PREFS };
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return { ...DEFAULT_ALERT_PREFS };
		return { ...DEFAULT_ALERT_PREFS, ...JSON.parse(raw) };
	} catch {
		return { ...DEFAULT_ALERT_PREFS };
	}
}

export const alertPrefs = $state<AlertPrefs>(loadPrefs());

export const alertState = $state({
	unreadCount: 0,
	/** Temporary override for the Test Alert button so you can see the tab title update live. */
	testPulseCount: 0,
	permission: (typeof Notification !== 'undefined' ? Notification.permission : 'unsupported') as
		NotificationPermission | 'unsupported',
	audioUnlocked: false,
	lastNote: ''
});

export function saveAlertPrefs() {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(alertPrefs));
	} catch {
		// Ignore storage restrictions.
	}
}

export function alertsActive(): boolean {
	return alertPrefs.sound || alertPrefs.browser || alertPrefs.tabTitle;
}

export async function requestBrowserPermission(): Promise<NotificationPermission | 'unsupported'> {
	if (typeof Notification === 'undefined') {
		alertState.permission = 'unsupported';
		return 'unsupported';
	}
	try {
		const result = await Notification.requestPermission();
		alertState.permission = result;
		if (result === 'granted') {
			alertPrefs.browser = true;
			saveAlertPrefs();
		}
		return result;
	} catch {
		return alertState.permission;
	}
}

function rowHref(row: InboxRow): string {
	const { id, kind, participantIds } = row.conversation;
	if (kind === 'group') return resolve('/group/[id]', { id });
	const who = person(participantIds[0] ?? '');
	if (!who) return resolve('/thread/[id]', { id });
	return `${resolve('/thread/[id]', { id: who.id })}?chat=${encodeURIComponent(id)}`;
}

function notifyBrowser(title: string, body: string, href?: string, tag?: string, at?: number) {
	if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
	try {
		// `at` tells the service worker that a push for the same message needs no second sound.
		const n = new Notification(title, { body, tag, data: { at } });
		n.onclick = () => {
			window.focus();
			if (href) goto(href);
			n.close();
		};
		return true;
	} catch {
		return false;
	}
}

let pulseTimer: ReturnType<typeof setTimeout> | undefined;

/** Trigger an immediate preview of sound, tab title indicator, and browser notification. */
export function sendTestAlert(mode: 'sound' | 'all' = 'all') {
	alertState.audioUnlocked = unlockAudio();
	if (mode === 'sound') {
		playAlertSound(alertPrefs.soundTone);
		alertState.lastNote = 'Played sound preview.';
		return;
	}

	const notes: string[] = [];
	if (alertPrefs.sound) {
		playAlertSound(alertPrefs.soundTone);
		notes.push('sound played');
	}
	if (alertPrefs.tabTitle) {
		alertState.testPulseCount = Math.max(alertState.unreadCount, 1);
		clearTimeout(pulseTimer);
		pulseTimer = setTimeout(() => (alertState.testPulseCount = 0), 5000);
		notes.push('tab title updated for 5s');
	}
	if (alertPrefs.browser) {
		const ok = notifyBrowser(
			'Alex Rivera · Yapiba',
			alertPrefs.showPreview ? 'Are you free Saturday for a climb?' : 'New message on WhatsApp',
			resolve('/messages'),
			'yap-test'
		);
		notes.push(ok ? 'browser notification sent' : 'browser notification blocked by permission');
	}
	alertState.lastNote = notes.length
		? `Test: ${notes.join(', ')}.`
		: 'Turn on an alert option above first.';
}

/**
 * Starts the global alert watcher in `+layout.svelte`.
 * Seeds initial watermarks silently so opening the app never replays old chimes,
 * then checks on every `fresh.tick` and on a quiet background interval even when hidden.
 */
export function startAlertWatcher(
	getOpenConversationId: () => string | undefined,
	isReady: () => boolean
) {
	let watermarks: Record<string, number> = {};
	let seeded = false;
	let checking = false;
	// Small 5s cushion tolerates minor client/server clock drift without alerting on old threads.
	const startedAt = Date.now() - 5_000;

	async function check() {
		if (checking || !isReady()) return;
		checking = true;
		try {
			const page = await askInbox({
				kind: 'all',
				channel: 'all',
				unread: true,
				unanswered: false,
				search: '',
				limit: 50
			});
			alertState.unreadCount = page.total;
			const { freshRows, nextWatermarks } = detectNewIncoming(page.rows, watermarks, {
				seeded,
				startedAt
			});
			watermarks = nextWatermarks;

			if (!seeded) {
				seeded = true;
				return;
			}
			// A rule may mark a message priority after it was first seen, so those are looked at again.
			// The claim below keeps one from sounding twice.
			const late = page.rows.filter(
				(row) =>
					row.conversation.priority &&
					row.message.senderId !== 'me' &&
					!row.message.deleted &&
					row.message.at.getTime() >= startedAt &&
					!freshRows.includes(row)
			);
			const candidates = [...freshRows, ...late];
			if (!candidates.length) return;

			const now = new Date();
			const hidden = document.visibilityState === 'hidden';
			const openConversationId = getOpenConversationId();

			const alertable = candidates.filter((row) => {
				const who =
					row.conversation.kind === 'direct'
						? person(row.conversation.participantIds[0] ?? '')
						: undefined;
				return shouldAlert(row, who, alertPrefs, now, {
					openConversationId,
					hidden
				});
			});

			if (!alertable.length) return;

			const keyOf = (r: InboxRow) => `${r.conversation.id}:${r.message.at.getTime()}`;
			const claimed = new Set(claimAlertKeys(alertable.map(keyOf)));
			const toNotify = alertable.filter((r) => claimed.has(keyOf(r)));
			if (!toNotify.length) return;

			// Hidden with push on, the notification brings the sound.
			if (alertPrefs.sound && !(hidden && push.id)) playAlertSound(alertPrefs.soundTone);
			if (alertPrefs.browser && (hidden || openConversationId !== toNotify[0].conversation.id)) {
				const top = toNotify[0];
				const who =
					top.conversation.kind === 'direct'
						? person(top.conversation.participantIds[0] ?? '')
						: undefined;
				const sender = who
					? displayName(who)
					: (top.conversation.title ?? top.message.senderName ?? 'New message');
				const body = alertPrefs.showPreview
					? top.message.text.slice(0, 140)
					: `New message on ${top.conversation.channel}`;
				notifyBrowser(
					toNotify.length > 1 ? `${sender} (+${toNotify.length - 1} more)` : sender,
					body,
					rowHref(top),
					`yap-msg-${top.conversation.id}`,
					top.message.at.getTime()
				);
			}
		} catch {
			// Quietly skip transient network hiccups.
		} finally {
			checking = false;
		}
	}

	// Unlock Web Audio on first user interaction, then detach the listeners.
	$effect(() => {
		if (alertState.audioUnlocked) return;
		const cleanup = () => {
			window.removeEventListener('pointerdown', unlock);
			window.removeEventListener('keydown', unlock);
		};
		const unlock = () => {
			if (unlockAudio()) {
				alertState.audioUnlocked = true;
				cleanup();
			}
		};
		window.addEventListener('pointerdown', unlock, { passive: true });
		window.addEventListener('keydown', unlock, { passive: true });
		return cleanup;
	});

	// Persist preferences whenever toggled, and tell the server if it notifies this device.
	$effect(() => {
		JSON.stringify(alertPrefs);
		saveAlertPrefs();
		const timer = setTimeout(() => void syncPushPrefs(), 500);
		return () => clearTimeout(timer);
	});

	// A device set up for push checks once that it still is.
	let pushChecked = false;
	$effect(() => {
		if (pushChecked || !isReady() || !push.id) return;
		pushChecked = true;
		void refreshPush();
	});

	// React to live SSE ticks and initial hydration.
	$effect(() => {
		void fresh.tick;
		if (isReady()) check();
	});

	// Background poll (30s) only while the tab is hidden; visible tabs receive instant SSE ticks.
	$effect(() => {
		const timer = setInterval(() => {
			if (document.visibilityState === 'hidden' && alertsActive()) check();
		}, 30_000);
		return () => clearInterval(timer);
	});
}

// Notifications while the app is closed (`server/push.ts`). The Android app registers by itself,
// then stores its device id under `yap:push:id` so this screen's choices apply to it.

const PUSH_ID = 'yap:push:id';
const PUSH_ENDPOINT = 'yap:push:endpoint';
const PUSH_PREFS = 'yap:push:prefs';

export type PushDevice = {
	id: string;
	name: string;
	service: string;
	prefs: DevicePrefs;
	/** False once it has signed out: it is told nothing until it signs in again. */
	signedIn: boolean;
	canSignOut: boolean;
};

const stored = (key: string) =>
	typeof localStorage === 'undefined' ? undefined : (localStorage.getItem(key) ?? undefined);

export const push = $state({
	id: stored(PUSH_ID),
	devices: [] as PushDevice[],
	practice: false,
	busy: false,
	note: ''
});

export const pushSupported = () =>
	typeof window !== 'undefined' &&
	'serviceWorker' in navigator &&
	'PushManager' in window &&
	'Notification' in window;

function remember(id?: string, endpoint?: string) {
	push.id = id;
	for (const [key, value] of [
		[PUSH_ID, id],
		[PUSH_ENDPOINT, endpoint]
	] as const) {
		if (value) localStorage.setItem(key, value);
		else localStorage.removeItem(key);
	}
	if (!id) localStorage.removeItem(PUSH_PREFS);
}

async function ask<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
	const answer = await fetch(path, {
		method,
		...(body !== undefined && {
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	});
	if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status}`);
	return answer.json();
}

type Listing = { practice: boolean; publicKey: string | null; devices: PushDevice[] };

/** The worker is registered by SvelteKit on load. Without one, waiting would never end. */
async function worker() {
	const found = await navigator.serviceWorker.getRegistration();
	if (!found) throw new Error('No service worker.');
	return navigator.serviceWorker.ready;
}

function deviceName() {
	const agent = navigator.userAgent;
	const where = ['iPhone', 'iPad', 'Android', 'Mac', 'Windows', 'Linux'].find((n) =>
		agent.includes(n)
	);
	const what = [
		['Edg/', 'Edge'],
		['Firefox/', 'Firefox'],
		['Chrome/', 'Chrome'],
		['Safari/', 'Safari']
	].find(([mark]) => agent.includes(mark))?.[1];
	return [what ?? 'Browser', where].filter(Boolean).join(' on ');
}

/** Ties the device to this sign-in. Without `prefs`, the ones the server has stay. */
async function register(subscription: PushSubscription, prefs?: DevicePrefs) {
	const { id } = await ask<{ id: string }>('/api/push/subscribe', 'POST', {
		...subscription.toJSON(),
		prefs,
		name: deviceName()
	});
	remember(id, subscription.endpoint);
	if (prefs) localStorage.setItem(PUSH_PREFS, JSON.stringify(prefs));
}

const sameKey = (key: ArrayBuffer | null, wanted: string) =>
	!!key &&
	btoa(String.fromCharCode(...new Uint8Array(key)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replace(/=+$/, '') === wanted;

export async function enablePush() {
	if (push.busy || !pushSupported()) return;
	push.busy = true;
	push.note = '';
	try {
		const permission = await Notification.requestPermission();
		alertState.permission = permission;
		if (permission !== 'granted') {
			push.note = 'Allow notifications for this site, then try again.';
			return;
		}
		const { publicKey } = await ask<Listing>('/api/push');
		if (!publicKey) return;
		const { pushManager } = await worker();
		let subscription = await pushManager.getSubscription();
		if (subscription && !sameKey(subscription.options.applicationServerKey, publicKey)) {
			await subscription.unsubscribe();
			subscription = null;
		}
		subscription ??= await pushManager.subscribe({
			userVisibleOnly: true,
			applicationServerKey: publicKey
		});
		await register(subscription, devicePrefs(alertPrefs));
		await refreshPush();
	} catch {
		push.note = 'This browser could not be set up. Try again in a moment.';
	} finally {
		push.busy = false;
	}
}

/** Reads the device list, and puts this device's side right where the two disagree. */
export async function refreshPush() {
	try {
		const listing = await ask<Listing>('/api/push');
		push.practice = listing.practice;
		push.devices = listing.devices;
		const { id } = push;
		if (!id) return;
		const subscription = pushSupported()
			? await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription()
			: undefined;
		const endpoint = stored(PUSH_ENDPOINT);
		if (!listing.devices.some((d) => d.id === id)) {
			// Removed from another device, or its push service said it had gone.
			await subscription?.unsubscribe();
			remember();
		} else if (endpoint && subscription === null) {
			// The browser dropped its side, such as after notifications were blocked.
			await removeDevice(id);
		} else if (endpoint && subscription && subscription.endpoint !== endpoint) {
			await register(subscription, devicePrefs(alertPrefs));
			await removeDevice(id);
		} else {
			// Signed in again since it registered: tie it to this sign-in.
			if (endpoint && subscription && !listing.devices.find((d) => d.id === id)?.signedIn) {
				await register(subscription);
				push.devices = (await ask<Listing>('/api/push')).devices;
			}
			adoptPushPrefs();
			await syncPushPrefs();
		}
	} catch {
		// Offline: the next visit looks again.
	}
}

/** Takes on choices changed for this device since it last sent its own. */
function adoptPushPrefs() {
	const server = push.devices.find((d) => d.id === push.id)?.prefs;
	const sent = stored(PUSH_PREFS);
	if (!server || !sent) return;
	const had = JSON.parse(sent);
	const changed = changedElsewhere(server, had);
	if (!Object.keys(changed).length) return;
	Object.assign(alertPrefs, changed);
	saveAlertPrefs();
	localStorage.setItem(PUSH_PREFS, JSON.stringify({ ...had, ...changed }));
}

/** Sends this screen's choices when they differ from what was last sent. */
async function syncPushPrefs() {
	const { id } = push;
	const prefs = devicePrefs(alertPrefs);
	const text = JSON.stringify(prefs);
	if (!id || stored(PUSH_PREFS) === text) return;
	try {
		await ask('/api/push/subscribe', 'PATCH', { id, prefs });
		localStorage.setItem(PUSH_PREFS, text);
	} catch {
		// Tried again at the next change or visit.
	}
}

async function removeDevice(id: string) {
	await ask('/api/push/subscribe', 'DELETE', { id });
	push.devices = push.devices.filter((d) => d.id !== id);
	if (push.id === id) remember();
}

export async function disablePush() {
	const { id } = push;
	if (push.busy || !id) return;
	push.busy = true;
	push.note = '';
	try {
		await removeDevice(id);
		if (pushSupported()) {
			const registration = await navigator.serviceWorker.getRegistration();
			await (await registration?.pushManager.getSubscription())?.unsubscribe();
		}
	} catch {
		push.note = 'Could not turn it off. Try again in a moment.';
	} finally {
		push.busy = false;
	}
}

/** Takes another device off the list, after the chance to undo has passed. */
export function forgetDevice(device: PushDevice) {
	const at = push.devices.findIndex((d) => d.id === device.id);
	push.devices = push.devices.filter((d) => d.id !== device.id);
	const timer = setTimeout(() => void removeDevice(device.id).catch(() => refreshPush()), 11_000);
	offerUndo(`Removed ${device.name || device.service}.`, () => {
		clearTimeout(timer);
		push.devices = push.devices.toSpliced(at, 0, device);
		// Too late to stop it, if the bar was held open: the list then says so.
		void refreshPush();
	});
}

export async function signOutDevice(device: PushDevice) {
	const name = device.name || device.service;
	try {
		await ask('/api/push/signout', 'POST', { id: device.id });
		push.note = `${name} is signed out.`;
	} catch {
		push.note = `Could not sign ${name} out. Try again in a moment.`;
	}
	await refreshPush();
}

export async function copyPrefsTo(device: PushDevice) {
	try {
		await ask('/api/push/subscribe', 'PATCH', { id: device.id, prefs: devicePrefs(alertPrefs) });
		push.note = `${device.name || device.service} now follows these choices.`;
	} catch {
		push.note = 'Could not change that device. Try again in a moment.';
	}
}

export async function testPush(id: string) {
	push.note = '';
	try {
		const { sent } = await ask<{ sent: boolean }>('/api/push/test', 'POST', { id });
		push.note = sent ? 'Test sent.' : 'The push service did not take it.';
		await refreshPush();
	} catch {
		push.note = 'Could not send a test.';
	}
}

/** Keeps the screens and the database in step. */
import { DEFAULT_TIERS, type TierSettings } from './tiers.ts';
import { invalidateAll } from '$app/navigation';
import { setConfiguredAgents, type Agent } from './agents.ts';
import { hasPendingKind, keyOf, pending, type Saved } from './changes.ts';
import { askAgain } from './messages.svelte.ts';
import type { Result } from './server/records.ts';
import { data } from './store.svelte.ts';
import type { Draft, Person, Task } from './types.ts';

type Records = {
	people: Person[];
	tasks: Task[];
	lastContact: Record<string, Date>;
	drafts: Draft[];
	localAgents?: Agent[];
	tiers?: TierSettings;
	versions: Record<string, number>;
	sample: boolean;
	canSend: boolean;
	live: boolean;
	/** Whether Google Contacts is connected, so screens say so only when true. */
	google: boolean;
};

/** `message` is only set when something needs saying; `saving`/`savedAt` give quiet save feedback. */
export const sync = $state({
	message: '',
	saving: false,
	savedAt: 0,
	sample: false,
	canSend: false,
	live: false,
	google: false
});

const saved: Saved = new Map();
let busy = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastHydratedAt = 0;

/** Minimum gap between automatic visibility-return reloads so alt-tabbing does not churn records. */
const RELOAD_COOLDOWN_MS = 3 * 60_000;

export function hydrate(records: Records | null) {
	saved.clear();
	lastHydratedAt = Date.now();
	data.people = records?.people ?? [];
	data.tasks = records?.tasks ?? [];
	data.lastContact = records?.lastContact ?? {};
	data.drafts = records?.drafts ?? [];
	data.tierSettings = records?.tiers ?? DEFAULT_TIERS;
	setConfiguredAgents(records?.localAgents ?? []);
	sync.sample = records?.sample ?? false;
	sync.canSend = records?.canSend ?? false;
	sync.live = records?.live ?? false;
	sync.google = records?.google ?? false;
	const remember = (kind: 'person' | 'task', list: { id: string }[]) => {
		for (const record of list) {
			const key = keyOf(kind, record.id);
			const version = records?.versions[key] ?? 0;
			saved.set(key, { json: JSON.stringify(record), version });
		}
	};
	remember('person', data.people);
	remember('task', data.tasks);
	askAgain();
}

function later(ms: number) {
	clearTimeout(timer);
	timer = setTimeout(flush, ms);
}

function say(text: string, ms = 6000) {
	sync.message = text;
	setTimeout(() => sync.message === text && (sync.message = ''), ms);
}

async function flush() {
	clearTimeout(timer);
	if (busy) return;
	const changes = pending(data, saved);
	if (!changes.length) return;
	busy = true;
	sync.saving = true;
	let retry = 100;
	try {
		const body = JSON.stringify({
			changes: changes.map(({ kind, version, record }) => ({ kind, version, record }))
		});
		const response = await fetch('/api/records', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body,
			// Lets a small save finish while the page is closing.
			keepalive: body.length < 60_000
		});
		if (response.status === 401) {
			sync.message = 'You have been signed out. Reload to sign in again.';
			retry = 0;
			return;
		}
		if (!response.ok) throw new Error(String(response.status));
		const { results }: { results: Result[] } = await response.json();
		let conflict = false;
		let invalid = false;
		for (const result of results) {
			const key = keyOf(result.kind, result.id);
			const sent = changes.find((c) => c.key === key)!;
			if (result.ok) saved.set(key, { json: sent.json, version: result.version });
			else if (result.why === 'conflict') conflict = true;
			else {
				// Do not resend something the server will refuse again.
				saved.set(key, { json: sent.json, version: sent.version });
				invalid = true;
			}
		}
		if (conflict) {
			await invalidateAll();
			say('That was changed somewhere else. This is now the latest.');
		} else if (invalid) say('One change could not be saved.');
		else {
			sync.message = '';
			sync.savedAt = Date.now();
		}
		// The Messages list filters on some of a contact's settings.
		if (changes.some((c) => c.kind === 'person')) askAgain();
	} catch {
		sync.message = 'Not saved yet. Trying again.';
		retry = 4000;
	} finally {
		busy = false;
		sync.saving = false;
		if (retry && pending(data, saved).length) later(retry);
	}
}

/**
 * Reads everything again after the server changed something itself. Saves what is waiting first,
 * or the reload would put back what you just did. Left alone if it cannot be saved.
 */
export async function reread() {
	for (let tries = 0; tries < 50 && (busy || pending(data, saved).length); tries++) {
		await flush();
		if (busy) await new Promise((done) => setTimeout(done, 100));
	}
	if (!busy && !pending(data, saved).length) await invalidateAll();
}

/** Call once while the root layout is being created. */
export function autosave() {
	// Separate watchers so editing a task never re-scans all contacts, and vice versa.
	$effect(() => {
		if (hasPendingKind('person', data.people, saved)) later(500);
	});
	$effect(() => {
		if (hasPendingKind('task', data.tasks, saved)) later(500);
	});

	let liveOpen = false;

	// Fallback 60s poll only when SSE is not actively open; live tabs get instant SSE ticks.
	$effect(() => {
		const poll = setInterval(() => {
			if (document.visibilityState === 'visible' && !liveOpen) askAgain();
		}, 60_000);
		return () => clearInterval(poll);
	});

	// And as soon as the server says something changed. Closed while hidden or unloading so
	// multiple open tabs never exhaust the browser's per-origin connection limit.
	$effect(() => {
		if (!sync.live) {
			liveOpen = false;
			return;
		}
		let feed: EventSource | undefined;
		const closeFeed = () => {
			if (!feed) return;
			feed.close();
			feed = undefined;
			liveOpen = false;
		};
		const follow = () => {
			if (document.visibilityState !== 'visible') {
				closeFeed();
			} else if (!feed) {
				feed = new EventSource('/api/messages/live');
				feed.onopen = () => {
					liveOpen = true;
				};
				feed.onerror = () => {
					liveOpen = false;
				};
				feed.onmessage = () => {
					askAgain();
					fetch('/api/drafts')
						.then((r) => (r.ok ? r.json() : null))
						.then((res) => {
							if (res && Array.isArray(res.drafts)) data.drafts = res.drafts;
						})
						.catch(() => {});
				};
			}
		};
		follow();
		document.addEventListener('visibilitychange', follow);
		window.addEventListener('pagehide', closeFeed);
		return () => {
			document.removeEventListener('visibilitychange', follow);
			window.removeEventListener('pagehide', closeFeed);
			closeFeed();
		};
	});

	$effect(() => {
		const visibility = () => {
			if (document.visibilityState === 'hidden') flush();
			// Coming back after a few minutes: pick up what another device changed without churning on every alt-tab.
			else if (
				!sync.sample &&
				!busy &&
				Date.now() - lastHydratedAt >= RELOAD_COOLDOWN_MS &&
				!pending(data, saved).length
			) {
				invalidateAll();
			}
		};
		const leaving = (event: BeforeUnloadEvent) => {
			if (!pending(data, saved).length) return;
			flush();
			event.preventDefault();
		};
		document.addEventListener('visibilitychange', visibility);
		window.addEventListener('beforeunload', leaving);
		return () => {
			document.removeEventListener('visibilitychange', visibility);
			window.removeEventListener('beforeunload', leaving);
		};
	});
}

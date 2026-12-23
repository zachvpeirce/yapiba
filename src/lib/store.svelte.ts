/**
 * What the screens show. Edit these records directly or through the functions below:
 * `sync.svelte.ts` notices any change to a person or task and saves it.
 */
import { emptyContact, splitName } from './contact.ts';
import { DEFAULT_TIERS, findTier, type TierSettings } from './tiers.ts';
import type { Mark, Tidy } from './inbox.ts';
import {
	askAgain,
	askMark,
	askNoReplies,
	askRestore,
	askSeen,
	askTidy
} from './messages.svelte.ts';
import { chooseMainNumber } from './people.ts';
import {
	applyProposal,
	awaitsReply,
	closedBySending,
	isClosed,
	snoozeTime,
	type Snooze
} from './rules.ts';
import { markTaskTouched } from './taskTouch.svelte.ts';
import { offerUndo } from './undo.svelte.ts';
import type {
	Channel,
	Conversation,
	Draft,
	Message,
	Person,
	Priority,
	Quote,
	Status,
	Task
} from './types.ts';

const MAX_CONVERSATIONS = 300;
const MAX_MARK_ENTRIES = 300;

/** Bounded LRU map of conversation summaries; avoids deep Svelte proxying and unbounded growth. */
const conversationCache = new Map<string, Conversation>();
let conversationsSnapshot = $state.raw<Conversation[]>([]);
let draftsSnapshot = $state.raw<Draft[]>([]);
let lastContactSnapshot = $state.raw<Record<string, Date>>({});
let tierSnapshot = $state.raw<TierSettings>(DEFAULT_TIERS);

function pruneRecord<T>(map: Record<string, T>, max = MAX_MARK_ENTRIES) {
	const keys = Object.keys(map);
	if (keys.length <= max) return;
	for (const key of keys.slice(0, keys.length - max)) delete map[key];
}

export const data = $state({
	people: [] as Person[],
	tasks: [] as Task[],
	/** Only the most recent conversations screens have asked for (bounded LRU). */
	get conversations(): Conversation[] {
		return conversationsSnapshot;
	},
	/** Practice sends. Nothing leaves the browser, and a reload clears them. */
	sent: [] as Message[],
	/** Server-managed suggested replies (immutable snapshot, no deep proxying). */
	get drafts(): Draft[] {
		return draftsSnapshot;
	},
	set drafts(value: Draft[]) {
		draftsSnapshot = value;
	},
	/** Server-managed last-contact timestamps (immutable snapshot, no deep proxying). */
	get lastContact(): Record<string, Date> {
		return lastContactSnapshot;
	},
	set lastContact(value: Record<string, Date>) {
		lastContactSnapshot = value;
	},
	/** Your relationship tiers, closest first. Changed only in Settings → Contacts. */
	get tierSettings(): TierSettings {
		return tierSnapshot;
	},
	set tierSettings(value: TierSettings) {
		tierSnapshot = value;
	},
	/** Opened here: the conversation, and the newest message it had then. */
	read: {} as Record<string, number>,
	/** "No reply needed" tapped here, the same way. */
	skipped: {} as Record<string, number>,
	/** Marked unread just now: not read again until you next open a screen. */
	held: {} as Record<string, boolean>,
	/** "Never needs a reply" changed here, for senders with no contact. */
	quiet: {} as Record<string, boolean>
});

/**
 * What you have typed and not sent, one per screen (a person or a group), with the channel
 * it was written for. Text drafts persist in sessionStorage across refreshes; attached files stay in memory.
 */
const UNSENT_KEY = 'yap:unsent-v1';

function loadUnsent(): Record<string, { conversationId: string; text: string; file?: File }> {
	if (typeof sessionStorage === 'undefined') return {};
	try {
		const raw = sessionStorage.getItem(UNSENT_KEY);
		if (!raw) return {};
		const parsed = JSON.parse(raw) as Record<string, { conversationId?: unknown; text?: unknown }>;
		const out: Record<string, { conversationId: string; text: string }> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v?.conversationId === 'string' && typeof v?.text === 'string' && v.text.trim()) {
				out[k] = { conversationId: v.conversationId, text: v.text };
			}
		}
		return out;
	} catch {
		return {};
	}
}

export const unsent: Record<string, { conversationId: string; text: string; file?: File }> =
	loadUnsent();

/**
 * Reactive set of conversation IDs that currently have an unsent draft.
 * Updated only on empty <-> non-empty transitions (or channel switches), never on every keystroke,
 * so typing in a chat does not invalidate InboxList or message timelines.
 */
const draftedIds = $state<Record<string, boolean>>(
	Object.fromEntries(Object.values(unsent).map((u) => [u.conversationId, true]))
);

let persistTimer: ReturnType<typeof setTimeout> | undefined;
let persistLifecycleBound = false;

function persistUnsentNow() {
	clearTimeout(persistTimer);
	persistTimer = undefined;
	if (typeof sessionStorage === 'undefined') return;
	try {
		const serializable: Record<string, { conversationId: string; text: string }> = {};
		for (const [k, v] of Object.entries(unsent)) {
			if (v.text.trim()) serializable[k] = { conversationId: v.conversationId, text: v.text };
		}
		if (Object.keys(serializable).length) {
			sessionStorage.setItem(UNSENT_KEY, JSON.stringify(serializable));
		} else {
			sessionStorage.removeItem(UNSENT_KEY);
		}
	} catch {
		// Ignore private-browsing or quota storage errors.
	}
}

function schedulePersistUnsent() {
	if (typeof window !== 'undefined' && !persistLifecycleBound) {
		persistLifecycleBound = true;
		window.addEventListener('pagehide', persistUnsentNow);
		document.addEventListener('visibilitychange', () => {
			if (document.visibilityState === 'hidden' && persistTimer) persistUnsentNow();
		});
	}
	clearTimeout(persistTimer);
	persistTimer = setTimeout(persistUnsentNow, 400);
}

function syncDraftedConversation(prevId?: string, nextId?: string) {
	if (prevId && prevId !== nextId) {
		const stillUsed = Object.values(unsent).some((u) => u.conversationId === prevId);
		if (!stillUsed && draftedIds[prevId]) delete draftedIds[prevId];
	}
	if (nextId && !draftedIds[nextId]) draftedIds[nextId] = true;
}

export function setUnsent(
	screen: string,
	draft: { conversationId: string; text: string; file?: File }
) {
	// Retain in-memory File attachments only for the active screen so switching chats frees blobs.
	if (draft.file) {
		for (const [k, v] of Object.entries(unsent)) {
			if (k !== screen && v.file) delete v.file;
		}
	}
	const prev = unsent[screen];
	unsent[screen] = draft;
	if (prev?.conversationId !== draft.conversationId || !draftedIds[draft.conversationId]) {
		syncDraftedConversation(prev?.conversationId, draft.conversationId);
	}
	schedulePersistUnsent();
}

export function clearUnsent(screen: string) {
	const prev = unsent[screen];
	if (prev) {
		delete unsent[screen];
		syncDraftedConversation(prev.conversationId, undefined);
		persistUnsentNow();
	}
}

/** Whether a conversation currently holds an unsent draft. */
export const hasDraft = (conversationId: string) => !!draftedIds[conversationId];

/** What you wrote and have not sent in a conversation. Empty when only a file waits. */
export const unsentText = (conversationId: string) =>
	Object.values(unsent).find((u) => u.conversationId === conversationId && u.text.trim())?.text;

/** The conversations holding something you wrote. */
export const writtenIn = () => Object.keys(draftedIds);

// randomUUID is missing on plain-http addresses other than localhost.
const newId = () => crypto.randomUUID?.() ?? String(Math.random()).slice(2);

const peopleById = $derived(new Map(data.people.map((p) => [p.id, p])));

export function person(id: string) {
	return peopleById.get(id);
}

const findTask = (id: string) => data.tasks.find((t) => t.id === id);

export function snooze(taskId: string, until: Date, untilReply = false) {
	const task = findTask(taskId);
	if (!task) return;
	if (isClosed(task)) task.status = 'todo';
	task.snoozedUntil = until;
	task.wakeOnReply = untilReply || undefined;
	task.statusChangedAt = new Date();
	markTaskTouched(taskId);
}

/** Back from being snoozed, now. */
export function unsnooze(taskId: string) {
	const task = findTask(taskId);
	if (task) {
		task.snoozedUntil = undefined;
		task.wakeOnReply = undefined;
		task.statusChangedAt = new Date();
		markTaskTouched(taskId);
	}
}

/** Changing the status also wakes the task. */
export function setStatus(taskId: string, status: Status) {
	const task = findTask(taskId);
	if (!task) return;
	task.status = status;
	task.snoozedUntil = undefined;
	task.wakeOnReply = undefined;
	task.statusChangedAt = new Date();
	markTaskTouched(taskId);
}

export function setDone(taskId: string, done: boolean) {
	setStatus(taskId, done ? 'done' : 'todo');
}

/** Your tap on Apply: the agent's change is made here, as an edit of yours, and autosaved. */
export function applyTask(taskId: string): (() => void) | undefined {
	const task = findTask(taskId);
	if (!task) return undefined;
	const personId = task.personId;
	const undo = applyProposal(task, personId ? person(personId) : undefined, new Date(), newId);
	if (undo) markTaskTouched(taskId);
	// Looked up again when it runs: a refresh in between replaces every record.
	return undo && (() => undo(findTask(taskId), personId ? person(personId) : undefined));
}

export function setTaskArchived(taskId: string, archived: boolean) {
	const task = findTask(taskId);
	if (task) task.archivedAt = archived ? new Date() : undefined;
}

/** Their tasks are hidden with them, not changed, so restoring brings everything back. */
export function setPersonArchived(personId: string, archived: boolean) {
	const p = person(personId);
	if (p) p.archivedAt = archived ? new Date() : undefined;
}

export function addTask(
	title: string,
	options: {
		reason?: string;
		personId?: string;
		conversationId?: string;
		priority?: Priority;
		dueOn?: string;
		assignee?: string;
		/** Stays snoozed until then. */
		remind?: Snooze;
	} = {}
) {
	const id = newId();
	data.tasks.push({
		id,
		type: 'own',
		personId: options.personId,
		conversationId: options.conversationId,
		title,
		reason: options.reason?.trim() ?? '',
		assignee: options.assignee ?? 'me',
		priority: options.priority ?? 'Medium',
		dueOn: options.dueOn,
		since: new Date(),
		status: 'todo',
		snoozedUntil: options.remind && snoozeTime(options.remind, new Date())
	});
	return id;
}

export const conversation = (id: string) => {
	void conversationsSnapshot;
	return conversationCache.get(id);
};

/** Keeps the most recently seen conversations (bounded LRU), for headings and sending. */
export function seen(conversations: Conversation[]) {
	if (!conversations.length) return;
	for (const found of conversations) {
		conversationCache.delete(found.id);
		conversationCache.set(found.id, found);
	}
	while (conversationCache.size > MAX_CONVERSATIONS) {
		const oldest = conversationCache.keys().next().value;
		if (oldest === undefined) break;
		conversationCache.delete(oldest);
	}
	conversationsSnapshot = [...conversationCache.values()];
}

export const isUnread = (c: Conversation) =>
	!!c.unread && !((data.read[c.id] ?? -1) >= (c.lastAt?.getTime() ?? 0));

export function markRead(conversations: Conversation[]) {
	const unread = conversations.filter((c) => isUnread(c) && !data.held[c.id]);
	if (!unread.length) return;
	for (const c of unread) data.read[c.id] = c.lastAt?.getTime() ?? 0;
	pruneRecord(data.read);
	// If this does not arrive, the mark comes back next time.
	askSeen(unread.map((c) => ({ id: c.id, at: c.lastAt ?? new Date(0) }))).catch(() => {});
}

const contactOf = (c: Conversation) =>
	c.kind === 'direct' ? person(c.participantIds[0] ?? '') : undefined;

/** Never needs a reply: set on the contact, or on a group or a sender with no contact. */
export const neverReplies = (c: Conversation) => {
	const who = contactOf(c);
	return who ? !!who.noReplies : (data.quiet[c.id] ?? !!c.noReplies);
};

export const isUnanswered = (c: Conversation) =>
	awaitsReply(c, neverReplies(c), data.skipped[c.id]) &&
	// A practice send answers it.
	!data.sent.some((m) => m.conversationId === c.id);

/** Opening a screen is reading it, even after marking it unread. */
export function releaseUnread() {
	data.held = {};
}

const MARKED: Record<Mark, string> = {
	read: 'read',
	unread: 'unread',
	noReply: 'as no reply needed',
	needsReply: 'as needing a reply'
};

/**
 * Marks conversations as far as what is on screen, and offers Undo. Rejects when it did not
 * save, after taking the mark off the screen again.
 */
export async function markChats(action: Mark, chats: Conversation[]) {
	const targets = chats.flatMap((c) => (c.lastAt ? [{ id: c.id, at: c.lastAt }] : []));
	if (!targets.length) return;
	const forget = () => {
		for (const { id } of targets) {
			delete data.read[id];
			delete data.skipped[id];
			delete data.held[id];
		}
	};
	// Shown at once; the server's answer follows.
	forget();
	for (const { id, at } of targets) {
		if (action === 'read') data.read[id] = at.getTime();
		if (action === 'noReply') data.skipped[id] = at.getTime();
		if (action === 'unread') data.held[id] = true;
	}
	pruneRecord(data.read);
	pruneRecord(data.skipped);
	const saving = askMark(action, targets);
	const count = targets.length > 1 ? `${targets.length} chats ` : '';
	offerUndo(
		`Marked ${count}${MARKED[action]}`,
		() => {
			saving
				.then(({ before }) => askRestore(before))
				.then(() => {
					forget();
					askAgain();
				})
				.catch(() => {});
		},
		{ tone: action === 'noReply' || action === 'read' ? 'done' : 'default' }
	);
	try {
		await saving;
		askAgain();
	} catch (error) {
		forget();
		throw error;
	}
}

/** These messages need no reply. Anything they send later waits again. */
export function skipReply(conversations: Conversation[]) {
	// Not saved shows as still waiting.
	markChats('noReply', conversations).catch(() => {});
}

/** One change to every old chat, with Undo. Rejects when it did not save. */
export async function tidyOld(action: Tidy, days: number) {
	const { before } = await askTidy(action, days);
	askAgain();
	if (!before.length) return;
	const count = before.length === 1 ? '1 chat' : `${before.length} chats`;
	offerUndo(`Marked ${count} ${MARKED[action]}`, () => {
		askRestore(before)
			.then(askAgain)
			.catch(() => {});
	});
}

export function setNeverReplies(c: Conversation, on: boolean) {
	const who = contactOf(c);
	if (who) {
		who.noReplies = on || undefined;
		return;
	}
	data.quiet[c.id] = on;
	pruneRecord(data.quiet);
	askNoReplies(c.id, on)
		.then(askAgain)
		.catch(() => delete data.quiet[c.id]);
}

/** The "Expect replies" button for a sender with no contact (see `setNoReplies`). */
export function expectReplies(c: Conversation) {
	if (contactOf(c)) return setNeverReplies(c, false);
	data.quiet[c.id] = false;
	delete data.skipped[c.id];
	askNoReplies(c.id, false, true)
		.then(askAgain)
		.catch(() => delete data.quiet[c.id]);
}

/** A message went: whatever was owed to that person is done. */
export function answered(conversationId: string) {
	const target = conversation(conversationId);
	// A group message does not answer what you owe one person.
	const who = target?.kind === 'direct' ? target.participantIds[0] : undefined;
	// Not waiting on you any more, here or on their other chats, before anything is read back.
	for (const c of data.conversations) {
		const theirs = !!who && c.kind === 'direct' && c.participantIds[0] === who && !c.flagged;
		if ((c === target || theirs) && c.lastAt) data.skipped[c.id] = c.lastAt.getTime();
	}
	if (!who) return;
	for (const id of closedBySending(data.tasks, who)) setDone(id, true);
}

/** Pretend send, for practice only: adds the bubble locally. Nothing leaves the browser. */
export function send(conversationId: string, text: string, replyTo?: Quote): string | undefined {
	const target = conversation(conversationId);
	if (!target) return undefined;
	const id = newId();
	data.sent.push({
		id,
		conversationId,
		senderId: 'me',
		text,
		at: new Date(),
		...(replyTo && { replyTo })
	});
	answered(conversationId);
	data.drafts = data.drafts.filter((d) => d.conversationId !== conversationId);
	return id;
}

export function addPerson(name: string) {
	const id = newId();
	data.people.push({
		...emptyContact(),
		id,
		name: splitName(name),
		tier: data.tierSettings.added,
		about: '',
		identities: [],
		notes: []
	});
	return id;
}

export function addNote(personId: string, text: string) {
	person(personId)?.notes.unshift({ id: newId(), text, at: new Date() });
}

export function removeNote(personId: string, noteId: string) {
	const p = person(personId);
	const index = p?.notes.findIndex((n) => n.id === noteId) ?? -1;
	if (!p || index < 0) return;
	const [note] = p.notes.splice(index, 1);
	offerUndo('Note removed', () => person(personId)?.notes.splice(index, 0, note));
}

export function addIdentity(personId: string, channel: Channel, handle: string) {
	const p = person(personId);
	p?.identities.push({
		id: newId(),
		channel,
		handle,
		preferred: p.identities.length === 0,
		confirmed: true
	});
}

export function removeIdentity(personId: string, identityId: string) {
	const p = person(personId);
	const index = p?.identities.findIndex((i) => i.id === identityId) ?? -1;
	if (!p || index < 0) return;
	const [removed] = p.identities.splice(index, 1);
	if (p.identities.length && !p.identities.some((i) => i.preferred)) {
		p.identities[0].preferred = true;
	}
	offerUndo(`${removed.channel} removed`, () => {
		person(personId)?.identities.splice(index, 0, removed);
		if (removed.preferred) markPreferred(personId, removed.id);
	});
}

/** A corrected handle. Chats that matched only the old one are unlinked at the next read. */
export function editIdentity(personId: string, identityId: string, handle: string) {
	const found = person(personId)?.identities.find((i) => i.id === identityId);
	if (!found || !handle.trim() || found.handle === handle.trim()) return;
	const before = found.handle;
	found.handle = handle.trim();
	offerUndo(`${found.channel} changed`, () => {
		const again = person(personId)?.identities.find((i) => i.id === identityId);
		if (again) again.handle = before;
	});
}

function markPreferred(personId: string, identityId: string) {
	for (const i of person(personId)?.identities ?? []) i.preferred = i.id === identityId;
}

/** Your choice of where to reach them. A phone number also becomes their main one. */
export function preferIdentity(personId: string, identityId: string) {
	markPreferred(personId, identityId);
	const who = person(personId);
	const identity = who?.identities.find((i) => i.id === identityId);
	if (who && identity) chooseMainNumber(who, identity.handle, identity.channel);
}

export function confirmIdentity(personId: string, identityId: string) {
	const identities = person(personId)?.identities ?? [];
	const match = identities.find((i) => i.id === identityId);
	if (match) match.confirmed = true;
	if (identities.every((i) => i.confirmed)) {
		for (const t of data.tasks) {
			if (t.type === 'identity' && t.personId === personId) {
				t.status = 'done';
				t.statusChangedAt = new Date();
			}
		}
	}
}

/** A tier's colour; grey for a name no longer on the list. */
export const tierColor = (name: string) => findTier(data.tierSettings, name)?.color ?? 'slate';

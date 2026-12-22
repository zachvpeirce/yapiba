/**
 * Notifications that arrive while Yapiba is closed, sent with Web Push. A browser and the Android
 * app (through UnifiedPush) both hand over an address and two keys, so one path serves both.
 *
 * What is sent is encrypted for that one device (RFC 8291): the push service in the middle can
 * not read it. It is `PushMessage` as JSON. Never logged, and never with practice data.
 */
import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';
import { z } from 'zod';
import { DEFAULT_ALERT_PREFS, devicePrefs, shouldAlert, type DevicePrefs } from '../alerts.ts';
import { displayName } from '../contact.ts';
import type { InboxRow } from '../inbox.ts';
import type { Person } from '../types.ts';
import type { Db } from './db/index.ts';
import { person, pushKey, pushReminded, pushSent, pushSubscription, session } from './db/schema.ts';
import { open, seal } from './keys.ts';
import { inbox } from './messages.ts';
import { isLeader } from './singleton.ts';

export type PushMessage = {
	title: string;
	body: string;
	/** A path in this app to open on a tap. */
	url: string;
	/** A newer notification with the same tag replaces the one on screen. */
	tag: string;
	/** When the message was said, or the thing came up, in milliseconds. */
	at: number;
	/** Stays on screen until dismissed, where the device allows that. */
	keep?: boolean;
};

export class PushError extends Error {}

/** Every phone and computer of one person. The longest unused goes to make room. */
const MAX_DEVICES = 10;
/** Older news than this is not worth waking a phone for, such as after a long stop. */
const FRESH = 30 * 60_000;
/** How long a push service holds a notification for a device that is off. */
const TTL = 12 * 3600;
const PREVIEW = 140;

/** Loopback and link-local addresses are never a push service. */
function reachable(url: URL) {
	const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
	return !(
		host === 'localhost' ||
		host.endsWith('.localhost') ||
		/^(127|0)\./.test(host) ||
		/^169\.254\./.test(host) ||
		/^(::1?$|fe[89ab][0-9a-f]:|::ffff:)/i.test(host)
	);
}

const endpoint = z
	.string()
	.max(2000)
	.refine((value) => {
		const url = URL.parse(value);
		return url?.protocol === 'https:' && !url.username && !url.password && reachable(url);
	}, 'A push address must be https and not this computer.');

const base64url = (bytes: number) =>
	z
		.string()
		.max(200)
		.refine(
			(value) =>
				/^[A-Za-z0-9_-]+={0,2}$/.test(value) && Buffer.from(value, 'base64').length === bytes
		);

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const prefsSchema = z.object({
	scope: z.enum(['priority', 'direct', 'all']),
	includeUnlinked: z.boolean(),
	quietHours: z.boolean(),
	quietStart: clock,
	quietEnd: clock,
	showPreview: z.boolean(),
	// Optional, so a screen loaded before these existed can still save.
	unsentMessages: z.boolean().optional(),
	dueTasks: z.boolean().optional(),
	snoozes: z.boolean().optional(),
	birthdays: z.boolean().optional()
});

export const subscriptionSchema = z.object({
	endpoint,
	keys: z.object({ p256dh: base64url(65), auth: base64url(16) }),
	/**
	 * Any left out stay as this device had them, or the usual ones for a new device. The Android
	 * app sends none.
	 */
	prefs: prefsSchema.partial().optional(),
	/** What to call the device in Settings. */
	name: z.string().trim().max(60).optional()
});

export const deviceId = (address: string) =>
	createHash('sha256').update(address).digest('hex').slice(0, 24);

/** `session` is the sign-in that registered the device: it is told nothing once that is gone. */
type Target = { endpoint: string; keys: { p256dh: string; auth: string }; session: string };
export type Device = typeof pushSubscription.$inferSelect;

/** This server's own key pair, made the first time it is asked for. */
export async function pushKeys(db: Db, ownerId: string) {
	const read = async () => (await db.select().from(pushKey).where(eq(pushKey.ownerId, ownerId)))[0];
	let row = await read();
	if (!row) {
		const made = generateVAPIDKeys();
		await db
			.insert(pushKey)
			.values({
				ownerId,
				publicKey: made.publicKey,
				privateKey: seal('push', made.privateKey)
			})
			.onConflictDoNothing();
		row = await read();
	}
	return { publicKey: row.publicKey, privateKey: open('push', row.privateKey) };
}

const mine = (ownerId: string, id: string) =>
	and(eq(pushSubscription.ownerId, ownerId), eq(pushSubscription.id, id));

export const subscriptions = (db: Db, ownerId: string): Promise<Device[]> =>
	db
		.select()
		.from(pushSubscription)
		.where(eq(pushSubscription.ownerId, ownerId))
		.orderBy(asc(pushSubscription.updatedAt), asc(pushSubscription.id));

const sessionIdOf = (row: Device) => (JSON.parse(open('push', row.target)) as Target).session;

/** The sign-in of the no-password local login, which keeps no sessions. */
export const LOCAL_SESSION = 'local';

/**
 * Whether the sign-in that registered a device still stands. Only signing out and resetting the
 * password end it, both by deleting the session: the device is told nothing until it is signed in
 * and registers again. How long since it was last opened does not matter.
 */
export async function signedIn(db: Db, row: Device): Promise<boolean> {
	const id = sessionIdOf(row);
	if (id === LOCAL_SESSION) {
		// Worth nothing as soon as any way of signing in is set up.
		return !process.env.OIDC_ISSUER && !process.env.BETTER_AUTH_SECRET;
	}
	const [found] = await db
		.select({ id: session.id })
		.from(session)
		.where(and(eq(session.id, id), eq(session.userId, row.ownerId)));
	return !!found;
}

export async function subscribe(
	db: Db,
	ownerId: string,
	{ endpoint, keys, prefs, name }: z.infer<typeof subscriptionSchema>,
	sessionId: string,
	now = new Date()
) {
	const id = deviceId(endpoint);
	const sealed = seal(
		'push',
		JSON.stringify({ endpoint, keys, session: sessionId } satisfies Target)
	);
	const [had] = await db.select().from(pushSubscription).where(mine(ownerId, id));
	const chosen = { ...devicePrefs(DEFAULT_ALERT_PREFS), ...had?.prefs, ...prefs };
	await db
		.insert(pushSubscription)
		.values({
			ownerId,
			id,
			target: sealed,
			service: new URL(endpoint).hostname,
			name: name ?? '',
			prefs: chosen,
			createdAt: now,
			updatedAt: now
		})
		.onConflictDoUpdate({
			target: [pushSubscription.ownerId, pushSubscription.id],
			set: { target: sealed, prefs: chosen, ...(name && { name }), updatedAt: now }
		});
	const extra = (await subscriptions(db, ownerId)).filter((r) => r.id !== id);
	const drop = extra.slice(0, Math.max(0, extra.length + 1 - MAX_DEVICES)).map((r) => r.id);
	if (drop.length) {
		await db
			.delete(pushSubscription)
			.where(and(eq(pushSubscription.ownerId, ownerId), inArray(pushSubscription.id, drop)));
	}
	return id;
}

/** What Settings shows. Never the address or keys. */
export async function devices(db: Db, ownerId: string) {
	return Promise.all(
		(await subscriptions(db, ownerId)).map(async (row) => {
			const { id, name, service, prefs, createdAt, lastSentAt } = row;
			const active = await signedIn(db, row).catch(() => false);
			return {
				id,
				name,
				service,
				prefs,
				createdAt,
				lastSentAt,
				signedIn: active,
				// The local login keeps no session to end.
				canSignOut: active && sessionIdOf(row) !== LOCAL_SESSION
			};
		})
	);
}

/**
 * Ends the sign-in a device registered with, such as on a lost phone: it is told nothing and has
 * to sign in again. It stays listed, as signed out. False when there is no sign-in to end.
 */
export async function signOutDevice(db: Db, ownerId: string, id: string) {
	const [row] = await db.select().from(pushSubscription).where(mine(ownerId, id));
	if (!row) return false;
	const ended = await db
		.delete(session)
		.where(and(eq(session.id, sessionIdOf(row)), eq(session.userId, ownerId)))
		.returning({ id: session.id });
	return ended.length > 0;
}

export async function setPrefs(
	db: Db,
	ownerId: string,
	id: string,
	prefs: z.infer<typeof prefsSchema>
) {
	const [had] = await db.select().from(pushSubscription).where(mine(ownerId, id));
	if (!had) return false;
	const changed = await db
		.update(pushSubscription)
		.set({ prefs: { ...had.prefs, ...prefs }, updatedAt: new Date() })
		.where(mine(ownerId, id))
		.returning({ id: pushSubscription.id });
	return changed.length > 0;
}

export async function unsubscribe(db: Db, ownerId: string, id: string) {
	await db.delete(pushSubscription).where(mine(ownerId, id));
	await db
		.delete(pushReminded)
		.where(and(eq(pushReminded.ownerId, ownerId), eq(pushReminded.deviceId, id)));
}

/** Who a push service may write to about this server. Never the owner's address or email. */
function contactUrl(env = process.env) {
	return env.BETTER_AUTH_URL?.startsWith('https://')
		? env.BETTER_AUTH_URL
		: 'https://yapiba.invalid';
}

export type Send = { fetch?: typeof fetch; ttl?: number };

/**
 * Hands one notification to the device's push service. A device that has gone is forgotten.
 * Says whether it was taken.
 */
export async function deliver(
	db: Db,
	row: Device,
	message: PushMessage,
	{ fetch: send = fetch, ttl = TTL }: Send = {}
): Promise<boolean> {
	try {
		const { publicKey, privateKey } = await pushKeys(db, row.ownerId);
		const target: Target = JSON.parse(open('push', row.target));
		const request = generateRequestDetails(target, JSON.stringify(message), {
			vapidDetails: { subject: contactUrl(), publicKey, privateKey },
			TTL: ttl,
			urgency: 'high',
			// Replaces one still waiting at the push service for the same chat.
			topic: createHash('sha256').update(message.tag).digest('base64url').slice(0, 32)
		});
		const answer = await send(request.endpoint, {
			method: 'POST',
			headers: request.headers as Record<string, string>,
			body: new Uint8Array(request.body!),
			// Only the address the device gave: a redirect could point anywhere.
			redirect: 'manual',
			signal: AbortSignal.timeout(10_000)
		});
		await answer.body?.cancel();
		if (answer.status === 404 || answer.status === 410) {
			await unsubscribe(db, row.ownerId, row.id);
			return false;
		}
		if (!answer.ok) {
			console.error('Push: refused with', answer.status);
			return false;
		}
		await db
			.update(pushSubscription)
			.set({ lastSentAt: new Date() })
			.where(mine(row.ownerId, row.id));
		return true;
	} catch (error) {
		// Only the kind of failure: its text can hold the address.
		console.error('Push:', error instanceof Error ? error.name : 'failed');
		return false;
	}
}

type Options = Send & {
	now?: Date;
	leader?: () => boolean;
	/** A dev server with practice data may send a test, to try a device. Never a message. */
	practiceTest?: boolean;
	/**
	 * A rule marked the message as priority after it was first looked at. Only devices set to
	 * "priority only" hear it, and the claim is skipped: the rule marks each message once, and a
	 * newer notification with the same tag replaces an earlier one on screen.
	 */
	priorityOnly?: boolean;
};

/** "Send a test" in Settings. Quiet hours do not apply: you asked. */
export async function sendTest(
	db: Db,
	ownerId: string,
	id: string,
	{ now = new Date(), leader = isLeader, practiceTest = false, ...send }: Options = {}
) {
	if ((process.env.YAP_SAMPLE && !practiceTest) || !leader())
		throw new PushError('This copy of Yapiba does not send notifications.');
	const [row] = await db.select().from(pushSubscription).where(mine(ownerId, id));
	if (!row) throw new PushError('That device is not set up any more.');
	if (!(await signedIn(db, row)))
		throw new PushError('That device is signed out. Open Yapiba on it and sign in.');
	const message = {
		title: 'Yapiba',
		body: 'Notifications reach this device.',
		url: '/settings/notifications',
		tag: 'yap-test',
		at: now.getTime()
	};
	return deliver(db, row, message, send);
}

/** Where a tap on a notification about a chat goes. */
export function chatPath(
	conversation: { id: string; kind: string },
	who: Pick<Person, 'id'> | undefined
) {
	const id = encodeURIComponent(conversation.id);
	if (conversation.kind === 'group') return `/group/${id}`;
	return who ? `/thread/${encodeURIComponent(who.id)}?chat=${id}` : `/thread/${id}`;
}

function wording(row: InboxRow, who: Person | undefined, preview: boolean) {
	const { conversation, message } = row;
	const group = conversation.kind === 'group';
	const title =
		(who ? displayName(who) : conversation.title || message.senderName) || 'New message';
	if (!preview) return { title, body: `New message on ${conversation.channel}` };
	const said =
		group && message.senderName ? `${message.senderName}: ${message.text}` : message.text;
	return { title, body: said.slice(0, PREVIEW) };
}

/** Takes this message for notifying, once: false when it, or a newer one, was taken before. */
async function claim(db: Db, ownerId: string, conversationId: string, messageAt: Date) {
	const taken = await db
		.insert(pushSent)
		.values({ ownerId, conversationId, messageAt })
		.onConflictDoUpdate({
			target: [pushSent.ownerId, pushSent.conversationId],
			set: { messageAt },
			setWhere: lt(pushSent.messageAt, messageAt)
		})
		.returning({ messageAt: pushSent.messageAt });
	return taken.length > 0;
}

/**
 * Looks at a chat that has just been read and tells the devices that want to know about its
 * newest message: only one that is unread, from someone else and recent, and only once. Each
 * device is judged by the same `shouldAlert` the browser uses, with its own choices.
 */
export async function pushNewMessage(
	db: Db,
	ownerId: string,
	conversationId: string,
	{ now = new Date(), leader = isLeader, priorityOnly = false, ...send }: Options = {}
) {
	if (process.env.YAP_SAMPLE || !leader()) return;
	const subscribed: Device[] = [];
	for (const device of await subscriptions(db, ownerId))
		if (await signedIn(db, device).catch(() => false)) subscribed.push(device);
	if (!subscribed.length) return;
	const [row] = (
		await inbox(db, ownerId, {
			kind: 'all',
			channel: 'all',
			unread: true,
			unanswered: false,
			search: '',
			only: [conversationId],
			limit: 1
		})
	).rows;
	if (!row || row.dateOnly || row.message.senderId === 'me' || row.message.deleted) return;
	if (now.getTime() - row.message.at.getTime() > FRESH) return;
	if (priorityOnly) {
		if (!row.conversation.priority) return;
	} else if (!(await claim(db, ownerId, conversationId, row.message.at))) return;

	const personId = row.conversation.kind === 'direct' && row.conversation.participantIds[0];
	const [found] = personId
		? await db
				.select()
				.from(person)
				.where(and(eq(person.ownerId, ownerId), eq(person.id, personId)))
		: [];
	const who = found && ({ ...(found.data as object), id: found.id } as Person);

	await Promise.all(
		subscribed.map((device) => {
			const prefs = { ...DEFAULT_ALERT_PREFS, ...device.prefs };
			if (priorityOnly && prefs.scope !== 'priority') return;
			if (!shouldAlert(row, who, prefs, now, { hidden: true })) return;
			return deliver(
				db,
				device,
				{
					...wording(row, who, prefs.showPreview),
					url: chatPath(row.conversation, who),
					tag: `yap-msg-${conversationId}`,
					at: row.message.at.getTime()
				},
				send
			);
		})
	);
}

let turn: Promise<unknown> = Promise.resolve();

/** The one call made where messages are read in. Never waited for, and never throws. */
export function notifyNewMessages(db: Db, ownerId: string, conversationId: string): void {
	if (process.env.YAP_SAMPLE) return;
	turn = turn
		.then(() => pushNewMessage(db, ownerId, conversationId))
		.catch((error) => console.error('Push:', error instanceof Error ? error.name : 'failed'));
}

/** A rule marked this chat's newest message as priority: tells the devices that wait for that. */
export function notifyPriority(db: Db, ownerId: string, conversationId: string): void {
	if (process.env.YAP_SAMPLE) return;
	turn = turn
		.then(() => pushNewMessage(db, ownerId, conversationId, { priorityOnly: true }))
		.catch((error) => console.error('Push:', error instanceof Error ? error.name : 'failed'));
}

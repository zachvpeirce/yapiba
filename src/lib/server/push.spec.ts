import { createECDH, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
// @ts-expect-error No types; it comes with web-push, which encrypts with it.
import ece from 'http_ece';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ALERT_PREFS, devicePrefs } from '../alerts.ts';
import { beeperReader } from './backend/beeper.ts';
import { ingest } from './beeper/ingest.ts';
import { gvAccount, gvChat, history, settle, standin } from './beeper/standin.ts';
import { openDb, type Db } from './db/index.ts';
import { conversation, message, pushKey, pushSubscription, session } from './db/schema.ts';
import { summarise } from './messages.ts';
import {
	deviceId,
	devices,
	LOCAL_SESSION,
	pushKeys,
	pushNewMessage,
	sendTest,
	setPrefs,
	signOutDevice,
	subscribe,
	subscriptionSchema,
	unsubscribe,
	type PushMessage
} from './push.ts';
import { ensureUser } from './records.ts';
import { resetLeader, runAsLeader } from './singleton.ts';

const NOON = new Date('2026-12-15T19:00:00Z');
const NIGHT = new Date('2026-12-15T07:00:00Z');
const prefs = { ...devicePrefs(DEFAULT_ALERT_PREFS), includeUnlinked: true };

/** A pretend device: its keys, and what it can read of what was sent to it. */
function device(name = 'one') {
	const ecdh = createECDH('prime256v1');
	ecdh.generateKeys();
	const auth = randomBytes(16);
	return {
		endpoint: `https://push.example.com/send/${name}`,
		keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') },
		read: (body: Uint8Array): PushMessage =>
			JSON.parse(
				ece
					.decrypt(Buffer.from(body), {
						version: 'aes128gcm',
						privateKey: ecdh,
						authSecret: auth.toString('base64url')
					})
					.toString('utf8')
			)
	};
}

type Sent = { url: string; headers: Record<string, string>; body: Uint8Array };
let sent: Sent[] = [];
let status = 201;
const pretend = (async (url: string, init: RequestInit) => {
	sent.push({
		url,
		headers: init.headers as Record<string, string>,
		body: init.body as Uint8Array
	});
	return new Response(null, { status });
}) as typeof fetch;

let db: Db;
let n = 0;
let me = '';

beforeAll(async () => {
	db = await openDb({});
});
beforeEach(async () => {
	sent = [];
	status = 201;
	me = `push-${++n}`;
	await ensureUser(db, { id: me, name: me, email: `${me}@example.com` });
});
afterEach(() => vi.unstubAllEnvs());

const opts = (now = NOON) => ({ now, leader: () => true, fetch: pretend });

async function chatWith(
	text: string,
	{ id = 'chat', at = new Date(NOON.getTime() - 60_000), fromMe = false, unread = 1 } = {}
) {
	await db
		.insert(conversation)
		.values({
			ownerId: me,
			id,
			accountId: 'wa',
			chatId: id,
			channel: 'WhatsApp',
			kind: 'direct',
			title: 'Sam Example',
			unreadCount: unread
		})
		.onConflictDoNothing();
	await db
		.insert(message)
		.values({ ownerId: me, conversationId: id, id: `m${at.getTime()}`, fromMe, at, text });
	await summarise(db, me, id);
}

async function signIn(expiresAt = new Date('2999-01-01')) {
	const id = randomBytes(8).toString('hex');
	await db.insert(session).values({ id, userId: me, token: id, expiresAt });
	return id;
}

const add = async (d = device(), extra = {}) => {
	const body = { endpoint: d.endpoint, keys: d.keys, prefs: { ...prefs, ...extra } };
	await subscribe(db, me, body, await signIn(), NOON);
	return d;
};

describe('the service worker', () => {
	/** Loads it with a pretend browser around it, and hands back what it listens for. */
	async function load({ shown = [] as { data: { at: number } }[], focused = false } = {}) {
		const on: Record<string, (event: unknown) => void> = {};
		const window = { focused, focus: vi.fn(), navigate: vi.fn(async () => ({})) };
		const worker = {
			location: { origin: 'https://yapiba.example.com' },
			registration: { getNotifications: async () => shown, showNotification: vi.fn() },
			clients: { matchAll: async () => [window], openWindow: vi.fn() },
			addEventListener: (name: string, run: (event: unknown) => void) => (on[name] = run)
		};
		vi.stubGlobal('self', worker);
		vi.resetModules();
		await import('../../service-worker.ts');
		/** Sends an event and waits for what it asked to be waited for. */
		const fire = async (name: string, event: object) => {
			let done: Promise<unknown> | undefined;
			on[name]({ ...event, waitUntil: (work: Promise<unknown>) => (done = work) });
			await done;
		};
		const push = (message: object) => fire('push', { data: { json: () => message } });
		return { worker, window, fire, push, show: worker.registration.showNotification };
	}
	afterEach(() => vi.unstubAllGlobals());

	const message = { title: 'Sam', body: 'Hello', url: '/thread/chat', tag: 'yap-msg-chat', at: 5 };

	it('shows what was sent, and something even when it can not be read', async () => {
		const { push, fire, show } = await load();
		await push(message);
		expect(show).toHaveBeenLastCalledWith(
			'Sam',
			expect.objectContaining({ body: 'Hello', tag: 'yap-msg-chat', renotify: true, silent: false })
		);
		await fire('push', { data: null });
		expect(show).toHaveBeenLastCalledWith('Yapiba', expect.objectContaining({ renotify: false }));
	});

	it('makes no second sound for a message the open app showed', async () => {
		const { push, show } = await load({ shown: [{ data: { at: 5 } }], focused: true });
		await push(message);
		expect(show).toHaveBeenLastCalledWith(
			'Sam',
			expect.objectContaining({ renotify: false, silent: true })
		);
		await push({ ...message, at: 6 });
		expect(show).toHaveBeenLastCalledWith('Sam', expect.objectContaining({ renotify: true }));
	});

	it('opens the chat on a tap, never another site', async () => {
		const { window, fire } = await load();
		const tap = (url: string) =>
			fire('notificationclick', { notification: { close: vi.fn(), data: { url } } });
		await tap('/thread/chat');
		expect(window.navigate).toHaveBeenLastCalledWith('https://yapiba.example.com/thread/chat');
		await tap('https://elsewhere.example.com/x');
		expect(window.navigate).toHaveBeenLastCalledWith('https://yapiba.example.com');
	});
});

describe('keys and devices', () => {
	it('makes one key pair and keeps the private half encrypted', async () => {
		const first = await pushKeys(db, me);
		expect(await pushKeys(db, me)).toEqual(first);
		const [row] = await db.select().from(pushKey).where(eq(pushKey.ownerId, me));
		expect(row.privateKey).not.toContain(first.privateKey);
	});

	it('keeps the address and keys encrypted, and never lists them', async () => {
		const d = await add();
		const [row] = await db.select().from(pushSubscription).where(eq(pushSubscription.ownerId, me));
		expect(row.target).not.toContain('push.example.com');
		const [listed] = await devices(db, me);
		expect(listed.service).toBe('push.example.com');
		expect(JSON.stringify(listed)).not.toContain(d.keys.auth);
		expect(JSON.stringify(listed)).not.toContain('/send/');
	});

	it('keeps a device choices when it registers again without any', async () => {
		const d = await add(device(), { showPreview: true });
		await subscribe(db, me, { endpoint: d.endpoint, keys: d.keys, prefs: {} }, LOCAL_SESSION);
		const [only, ...more] = await devices(db, me);
		expect(more).toEqual([]);
		expect(only.prefs.showPreview).toBe(true);
		expect(await setPrefs(db, me, only.id, prefs)).toBe(true);
		expect(await setPrefs(db, 'someone-else', only.id, prefs)).toBe(false);
		await unsubscribe(db, me, only.id);
		expect(await devices(db, me)).toEqual([]);
	});

	it('holds at most ten devices', async () => {
		for (let i = 0; i < 12; i++) {
			const d = device(`d${i}`);
			const body = { endpoint: d.endpoint, keys: d.keys };
			await subscribe(db, me, body, LOCAL_SESSION, new Date(NOON.getTime() + i));
		}
		expect(await devices(db, me)).toHaveLength(10);
	});

	it('takes only an https address that is not this computer', () => {
		const { keys } = device();
		const ok = (endpoint: string) => subscriptionSchema.safeParse({ endpoint, keys }).success;
		expect(ok('https://fcm.googleapis.com/fcm/send/abc')).toBe(true);
		expect(ok('https://ntfy.example.com/upAbC?up=1')).toBe(true);
		for (const bad of [
			'http://push.example.com/x',
			'https://localhost/x',
			'https://127.0.0.1/x',
			'https://2130706433/x',
			'https://[::1]/x',
			'https://[::ffff:127.0.0.1]/x',
			'https://169.254.169.254/latest',
			'https://user:pass@push.example.com/x',
			'not an address'
		])
			expect(ok(bad), bad).toBe(false);
		expect(
			subscriptionSchema.safeParse({
				endpoint: 'https://push.example.com/x',
				keys: { ...keys, auth: 'short' }
			}).success
		).toBe(false);
	});
});

describe('signing out', () => {
	/** Exactly what `android/.../Server.kt` posts. */
	const fromAndroid = ({ endpoint, keys }: ReturnType<typeof device>) =>
		subscriptionSchema.parse({ endpoint, keys: { ...keys }, prefs: {} });

	it('takes the Android app registration, which names no choices', async () => {
		await subscribe(db, me, fromAndroid(device()), await signIn());
		const [only] = await devices(db, me);
		expect(only.prefs).toEqual(devicePrefs(DEFAULT_ALERT_PREFS));
		expect(only.signedIn).toBe(true);
	});

	it('tells a device nothing once its sign-in is gone, until it registers again', async () => {
		const d = device();
		const signedInAs = await signIn();
		await subscribe(db, me, fromAndroid(d), signedInAs);
		const [{ id }] = await devices(db, me);
		await setPrefs(db, me, id, prefs);
		// What signing out does, and a password reset does to every sign-in at once.
		await db.delete(session).where(eq(session.id, signedInAs));
		await chatWith('Private');
		await pushNewMessage(db, me, 'chat', opts());
		await expect(sendTest(db, me, id, opts())).rejects.toThrow('signed out');
		expect(sent).toEqual([]);
		expect((await devices(db, me))[0].signedIn).toBe(false);

		await subscribe(db, me, fromAndroid(d), await signIn());
		await chatWith('Later', { at: new Date(NOON.getTime() - 1000) });
		await pushNewMessage(db, me, 'chat', opts());
		expect(sent).toHaveLength(1);
		expect((await devices(db, me))[0].prefs).toEqual(prefs);
	});

	it('keeps a device that was not opened for a long time, but not one with no sign-in', async () => {
		await subscribe(db, me, fromAndroid(device('idle')), await signIn(new Date('2020-01-01')));
		await subscribe(db, me, fromAndroid(device('none')), 'no-such-session', NOON);
		const listed = await devices(db, me);
		expect(listed.map((d) => d.signedIn).sort()).toEqual([false, true]);
	});

	it('signs out one device and leaves the others', async () => {
		const [lost, kept] = [device('lost'), device('kept')];
		const lostSession = await signIn();
		await subscribe(db, me, fromAndroid(lost), lostSession);
		await subscribe(db, me, fromAndroid(kept), await signIn());
		const [first] = (await devices(db, me)).filter((d) => d.canSignOut);
		expect(await signOutDevice(db, 'someone-else', first.id)).toBe(false);
		expect(await signOutDevice(db, me, deviceId(lost.endpoint))).toBe(true);
		expect(await db.select().from(session).where(eq(session.id, lostSession))).toEqual([]);
		const listed = await devices(db, me);
		expect(listed.find((d) => d.id === deviceId(lost.endpoint))).toMatchObject({
			signedIn: false,
			canSignOut: false
		});
		expect(listed.find((d) => d.id === deviceId(kept.endpoint))?.signedIn).toBe(true);
		expect(await signOutDevice(db, me, deviceId(lost.endpoint))).toBe(false);
	});

	it('has no sign-in to end on the local login', async () => {
		const d = device();
		await subscribe(db, me, fromAndroid(d), LOCAL_SESSION);
		expect((await devices(db, me))[0].canSignOut).toBe(false);
		expect(await signOutDevice(db, me, deviceId(d.endpoint))).toBe(false);
	});

	it('trusts the local login only while no sign-in is set up', async () => {
		await subscribe(db, me, fromAndroid(device()), LOCAL_SESSION);
		vi.stubEnv('BETTER_AUTH_SECRET', '');
		vi.stubEnv('OIDC_ISSUER', '');
		expect((await devices(db, me))[0].signedIn).toBe(true);
		vi.stubEnv('BETTER_AUTH_SECRET', 'a-made-up-secret');
		expect((await devices(db, me))[0].signedIn).toBe(false);
	});
});

describe('a new message', () => {
	it('reaches the device encrypted, without its words unless previews are on', async () => {
		const quiet = await add(device('quiet'));
		const shows = await add(device('shows'), { showPreview: true });
		await chatWith('Dinner on Friday?');
		await pushNewMessage(db, me, 'chat', opts());

		expect(sent).toHaveLength(2);
		const at = (d: ReturnType<typeof device>) => sent.find((s) => s.url === d.endpoint)!;
		expect(quiet.read(at(quiet).body)).toMatchObject({
			title: 'Sam Example',
			body: 'New message on WhatsApp',
			url: '/thread/chat',
			tag: 'yap-msg-chat'
		});
		expect(shows.read(at(shows).body).body).toBe('Dinner on Friday?');
		expect(at(quiet).headers.Authorization).toContain('vapid');
		expect(at(quiet).headers.Topic).toBeTruthy();
		expect(Buffer.from(at(shows).body).toString('utf8')).not.toContain('Dinner');
	});

	it('notifies once for a message, and again for a newer one with the same tag', async () => {
		const d = await add();
		await chatWith('One');
		await pushNewMessage(db, me, 'chat', opts());
		await pushNewMessage(db, me, 'chat', opts());
		expect(sent).toHaveLength(1);
		await chatWith('Two', { at: new Date(NOON.getTime() - 1000), unread: 2 });
		await pushNewMessage(db, me, 'chat', opts());
		expect(sent).toHaveLength(2);
		expect(d.read(sent[1].body).tag).toBe(d.read(sent[0].body).tag);
		expect(sent[1].headers.Topic).toBe(sent[0].headers.Topic);
	});

	it('sends nothing in quiet hours, nor later for what came then', async () => {
		await add();
		await chatWith('Late', { at: new Date(NIGHT.getTime() - 60_000) });
		await pushNewMessage(db, me, 'chat', opts(NIGHT));
		await pushNewMessage(db, me, 'chat', opts(new Date(NIGHT.getTime() + 60_000)));
		expect(sent).toEqual([]);
	});

	it('follows each device own scope', async () => {
		await add(device('priority'), { scope: 'priority' });
		await chatWith('Hello');
		await pushNewMessage(db, me, 'chat', opts());
		expect(sent).toEqual([]);
	});

	it('tells a priority-only device once a rule marks the message, and no other device twice', async () => {
		await add(device('priority'), { scope: 'priority' });
		await add(device('all'), { scope: 'all' });
		await chatWith('Hello');
		await pushNewMessage(db, me, 'chat', opts());
		// The first look: only the device that wants everything hears.
		expect(sent).toHaveLength(1);
		await db
			.update(conversation)
			.set({ priorityAt: new Date(NOON.getTime() - 60_000) })
			.where(eq(conversation.id, 'chat'));
		await pushNewMessage(db, me, 'chat', { ...opts(), priorityOnly: true });
		expect(sent).toHaveLength(2);
	});

	it('stays silent for your own, read and old messages', async () => {
		await add();
		await chatWith('Mine', { id: 'a', fromMe: true });
		await chatWith('Read elsewhere', { id: 'b', unread: 0 });
		await chatWith('Yesterday', { id: 'c', at: new Date(NOON.getTime() - 86_400_000) });
		for (const id of ['a', 'b', 'c', 'missing']) await pushNewMessage(db, me, id, opts());
		expect(sent).toEqual([]);
	});

	it('never sends for practice data, or from a copy that does not run the timers', async () => {
		await add();
		await chatWith('Hi');
		await pushNewMessage(db, me, 'chat', { ...opts(), leader: () => false });
		vi.stubEnv('YAP_SAMPLE', '1');
		await pushNewMessage(db, me, 'chat', opts());
		expect(sent).toEqual([]);
	});

	it('sends a practice test only where a dev server asks for it', async () => {
		await add();
		const [{ id }] = await devices(db, me);
		vi.stubEnv('YAP_SAMPLE', '1');
		await expect(sendTest(db, me, id, opts())).rejects.toThrow('does not send');
		expect(await sendTest(db, me, id, { ...opts(), practiceTest: true })).toBe(true);
		expect(sent).toHaveLength(1);
	});

	it('forgets a device its push service says has gone, but not on a passing failure', async () => {
		await add();
		const [{ id }] = await devices(db, me);
		status = 500;
		expect(await sendTest(db, me, id, opts())).toBe(false);
		expect(await devices(db, me)).toHaveLength(1);
		status = 410;
		expect(await sendTest(db, me, id, opts())).toBe(false);
		expect(await devices(db, me)).toEqual([]);
	});
});

describe('reading messages in', () => {
	afterEach(() => {
		resetLeader();
		vi.unstubAllGlobals();
	});

	it('notifies about what has just arrived, on the first look at a chat too', async () => {
		const d = await add(device('ingest'), { quietHours: false });
		const alex = gvChat('15555550101', 'Alex R', { unreadCount: 1 });
		const pretendBeeper = standin(
			settle({
				accounts: [gvAccount],
				chats: [structuredClone(alex)],
				messages: { [alex.id]: history(alex, 1, new Date(Date.now() - 60_000)) }
			})
		);
		vi.stubGlobal('fetch', pretend);
		runAsLeader(() => {});
		await ingest(db, me, beeperReader(pretendBeeper.api), { pause: 0 });
		await vi.waitFor(() => expect(sent).toHaveLength(1), { timeout: 10_000 });
		expect(d.read(sent[0].body).body).toBe('New message on Google Voice');
	});
});

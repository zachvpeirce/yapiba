// Answers the phase 0 questions (docs/MATRIX_PLAN.md) from the trial server. Run it
// yourself: `node deploy/matrix/trial/probe.mjs`. It asks for the trial account's password.
//
// It prints counts, dates and yes or no, never a name, a number or a message, so its output
// is safe to paste to an agent. It only reads (apart from signing in and out): no read
// receipt is sent. It keeps fingerprints of chat and message ids in .probe-ids.json so a
// second run, after a restart, can say whether they changed.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const BASE = process.env.MATRIX_TRIAL_URL ?? 'http://localhost:8008';
const IDS = fileURLToPath(new URL('.probe-ids.json', import.meta.url));

function askPassword() {
	let muted = false;
	const output = new Writable({
		write(chunk, _encoding, done) {
			if (!muted) process.stderr.write(chunk);
			done();
		}
	});
	const reader = createInterface({ input: process.stdin, output, terminal: true });
	return new Promise((resolve) => {
		reader.question('Password for @owner on the trial server: ', (answer) => {
			reader.close();
			process.stderr.write('\n');
			resolve(answer);
		});
		muted = true;
	});
}

let token;
async function call(path, { method = 'GET', body } = {}) {
	const response = await fetch(BASE + '/_matrix/client' + path, {
		method,
		headers: {
			...(token && { authorization: `Bearer ${token}` }),
			...(body && { 'content-type': 'application/json' })
		},
		body: body && JSON.stringify(body)
	});
	if (response.status === 429) {
		const { retry_after_ms: wait = 1000 } = await response.json();
		await new Promise((resolve) => setTimeout(resolve, wait));
		return call(path, { method, body });
	}
	if (!response.ok) {
		const { errcode = '' } = await response.json().catch(() => ({}));
		// The path holds room and user ids, which hold numbers: keep it out of the message.
		throw new Error(`${method} failed: ${response.status} ${errcode}`);
	}
	return response.json();
}

async function allEvents(room) {
	const events = [];
	let from = '';
	for (;;) {
		const page = await call(
			`/v3/rooms/${encodeURIComponent(room)}/messages?dir=b&limit=1000${from}`
		);
		events.push(...page.chunk);
		if (!page.end) return events;
		from = `&from=${encodeURIComponent(page.end)}`;
	}
}

const fingerprint = (id) => createHash('sha256').update(id).digest('hex').slice(0, 24);
const day = (ts) => (ts ? new Date(ts).toISOString().slice(0, 10) : 'none');
const tally = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
const counts = (map) => [...map].map(([key, count]) => `${key} ${count}`).join(', ') || 'none';

const password = await askPassword();
({ access_token: token } = await call('/v3/login', {
	method: 'POST',
	body: {
		type: 'm.login.password',
		identifier: { type: 'm.id.user', user: 'owner' },
		password,
		initial_device_display_name: 'Phase 0 probe'
	}
}));

try {
	const { user_id: me } = await call('/v3/account/whoami');
	const filter = encodeURIComponent(JSON.stringify({ room: { timeline: { limit: 1 } } }));
	const sync = await call(`/v3/sync?timeout=0&filter=${filter}`);
	const joined = Object.entries(sync.rooms?.join ?? {});

	const ghosts = new Set();
	const types = new Map();
	const extras = new Map();
	const sizes = [];
	const roomIds = [];
	const eventIds = [];
	let oldest = Infinity;
	let newest = 0;
	let mine = 0;
	let theirs = 0;
	let mineAsGhost = 0;
	let recentMine = 0;
	let dms = 0;
	let groups = 0;
	let unreadRooms = 0;
	let unread = 0;
	const myNumbers = new Set();
	/** Who sent each message that was not sent as you. */
	const others = [];
	let twoSided = 0;
	let botNotices = 0;
	let otherNotices = 0;

	// A one-to-one chat names the login it belongs to: your number, so the ghost that would be you.
	const states = new Map();
	for (const [roomId] of joined) {
		const state = await call(`/v3/rooms/${encodeURIComponent(roomId)}/state`);
		states.set(roomId, state);
		const receiver = state.find((event) => event.type === 'm.bridge')?.content?.channel?.[
			'fi.mau.receiver'
		];
		if (receiver) myNumbers.add(`tel:+${receiver}`);
	}

	for (const [roomId, room] of joined) {
		const state = states.get(roomId);
		const bridge = state.find((event) => event.type === 'm.bridge')?.content;
		const space = state.find((event) => event.type === 'm.room.create')?.content?.type;
		if (!bridge || space === 'm.space') continue; // the bot chat and the spaces

		if (bridge['com.beeper.room_type'] === 'dm') dms++;
		else groups++;
		roomIds.push(fingerprint(roomId));
		const count = room.unread_notifications?.notification_count ?? 0;
		if (count) unreadRooms++;
		unread += count;

		for (const event of state) {
			if (event.type === 'm.room.member' && event.state_key.startsWith('@whatsapp_')) {
				ghosts.add(event.state_key);
			}
		}

		let messages = 0;
		const speakers = new Set();
		for (const event of await allEvents(roomId)) {
			if (event.type === 'm.reaction') tally(extras, 'reactions');
			if (event.type !== 'm.room.message' && event.type !== 'm.sticker') continue;
			messages++;
			eventIds.push(fingerprint(event.event_id));
			oldest = Math.min(oldest, event.origin_server_ts);
			newest = Math.max(newest, event.origin_server_ts);
			tally(types, event.content?.msgtype ?? event.type);
			if (event.content?.msgtype === 'm.notice') {
				if (event.sender.startsWith('@whatsappbot:')) botNotices++;
				else otherNotices++;
			} else if (event.sender !== me) speakers.add(event.sender);
			const relates = event.content?.['m.relates_to'];
			if (relates?.['m.in_reply_to']) tally(extras, 'replies');
			if (relates?.rel_type === 'm.replace') tally(extras, 'edits');
			if (event.sender === me) {
				mine++;
				if (Date.now() - event.origin_server_ts < 15 * 60_000) recentMine++;
			} else {
				others.push(event.sender);
				if (event.sender.startsWith('@whatsapp_')) ghosts.add(event.sender);
			}
		}
		// Two others speaking in a one-to-one chat means one of them is you, as a ghost.
		if (bridge['com.beeper.room_type'] === 'dm' && speakers.size > 1) twoSided++;
		sizes.push(messages);
	}

	const myGhosts = new Set();
	// Phone numbers: from each ghost's global profile, and from the form of its id.
	let withTel = 0;
	let numberIds = 0;
	let lidIds = 0;
	for (const ghost of ghosts) {
		const profile = await call(`/v3/profile/${encodeURIComponent(ghost)}`).catch(() => ({}));
		const identifiers = profile['com.beeper.bridge.identifiers'] ?? [];
		if (identifiers.some((id) => id.startsWith('tel:'))) withTel++;
		if (identifiers.some((id) => myNumbers.has(id))) myGhosts.add(ghost);
		if (/^@whatsapp_\d+:/.test(ghost)) numberIds++;
		if (/^@whatsapp_lid-/.test(ghost)) lidIds++;
	}

	// Your own ghost is the one with your number, whether its id is the number or a hidden id.
	for (const sender of others) {
		if (myGhosts.has(sender)) mineAsGhost++;
		else theirs++;
	}

	sizes.sort((a, b) => b - a);
	console.log(`Chats: ${dms} one-to-one, ${groups} group`);
	console.log(
		`1. Messages: ${eventIds.length}, oldest ${day(oldest < Infinity && oldest)}, newest ${day(newest)}; ` +
			`largest chats ${sizes.slice(0, 8).join(', ') || 'none'}`
	);
	console.log(
		`2. People: ${ghosts.size}; with a phone number in their profile ${withTel}; ` +
			`id is a number ${numberIds}, id is a hidden id ${lidIds}`
	);
	console.log(
		`3. Messages as you ${mine} (${recentMine} in the last 15 minutes), as your own ghost ${mineAsGhost}, from others ${theirs}; ` +
			`one-to-one chats with two others speaking ${twoSided}`
	);

	if (existsSync(IDS)) {
		const before = JSON.parse(readFileSync(IDS, 'utf8'));
		const rooms = new Set(roomIds);
		const events = new Set(eventIds);
		console.log(
			`4. Since ${before.at}: chats still there ${before.rooms.filter((id) => rooms.has(id)).length} of ${before.rooms.length}, ` +
				`messages ${before.events.filter((id) => events.has(id)).length} of ${before.events.length}; now ${roomIds.length} and ${eventIds.length}`
		);
	} else {
		writeFileSync(
			IDS,
			JSON.stringify({ at: new Date().toISOString(), rooms: roomIds, events: eventIds })
		);
		console.log('4. Ids remembered. Restart the containers, then run this again.');
	}

	console.log(`5. Kinds: ${counts(types)}; ${counts(extras)}`);
	console.log(`5. Notices: from the bridge bot ${botNotices}, from people ${otherNotices}`);
	console.log(`5. Unread: ${unread} in ${unreadRooms} chats`);
} finally {
	await call('/v3/logout', { method: 'POST', body: {} });
}

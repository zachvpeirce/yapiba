import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { can } from '#lib/server/access.ts';
import { feedState, readerFor, readSoon } from '#lib/server/beeper/connection.ts';
import { health } from '#lib/server/beeper/health.ts';
import {
	addContact,
	answerLink,
	findChats,
	linkedTo,
	rematch,
	unlink
} from '#lib/server/beeper/link.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	cancel,
	clearOutgoing,
	directChat,
	hasDirectChat,
	heldNotice,
	outgoing,
	reactTo,
	Refused,
	refresh,
	reschedule,
	restore,
	scheduleMessage,
	senderFor,
	sendMessage,
	sendWaiting,
	startChat,
	syncMarkLater,
	syncRead
} from '#lib/server/outbox.ts';
import { bringIn } from '#lib/server/newChat.ts';
import { findPeople } from '#lib/server/findPeople.ts';
import { syncSoon } from '#lib/server/google/connection.ts';
import {
	chat,
	inbox,
	mark,
	markSeen,
	messagesAround,
	messagesByRef,
	restoreMarks,
	setNoReplies,
	tidy,
	tidyCounts
} from '#lib/server/messages.ts';
import { AGES, MARKS, TIDY } from '#lib/inbox.ts';
import { isValidChannelName } from '#lib/channels.ts';
import { channelStates, setChannel, voiceNotesOn } from '#lib/server/channels.ts';
import { WAVE_PEAK, WAVE_POINTS } from '#lib/voice.ts';
import type { RequestHandler } from './$types';

const channelName = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.refine((v) => isValidChannelName(v));

// All POST, so a search never ends up in an address or a server's request log.
const id = z.string().min(1).max(200);
const place = z.object({ at: z.coerce.date(), id: z.string().max(500) });
const limit = z.number().int().min(1).max(500).optional();
const ids = z.array(id).max(1000);
const when = z.coerce.date().nullable();
const days = z.literal(AGES);
/** The file uploaded is a recording. Its length is read from the audio on the server. */
const voice = z
	.object({ waveform: z.array(z.number().int().min(0).max(WAVE_PEAK)).max(WAVE_POINTS) })
	.optional();
const marks = z.object({
	id,
	seenAt: when,
	markedUnread: z.boolean(),
	noReplyAt: when,
	needsReplyAt: when
});

const body = z.discriminatedUnion('want', [
	z.object({
		want: z.literal('inbox'),
		kind: z.enum(['all', 'direct', 'group']),
		channel: z.union([z.literal('all'), channelName]),
		unread: z.boolean(),
		unanswered: z.boolean(),
		scheduled: z.boolean().optional(),
		search: z.string().max(200),
		only: ids.optional(),
		written: ids.optional(),
		open: id.optional(),
		before: place.extend({ rank: z.number().int().min(0).max(9).optional() }).optional(),
		limit
	}),
	z.object({
		want: z.literal('chat'),
		person: id.optional(),
		conversation: id.optional(),
		only: ids.optional(),
		before: place.optional(),
		limit
	}),
	z.object({
		want: z.literal('quoted'),
		refs: z.array(z.object({ conversationId: id, id: z.string().max(500) })).max(500)
	}),
	z.object({
		want: z.literal('around'),
		conversationId: id,
		ids: z.array(z.string().max(500)).max(5),
		until: z.coerce.date()
	}),
	z.object({
		want: z.literal('send'),
		id: z.uuid(),
		conversation: id,
		text: z.string().trim().max(10_000),
		/** A file was uploaded under this id. */
		file: z.boolean().optional(),
		voice,
		/** The message this answers. */
		replyTo: id.optional()
	}),
	z.object({ want: z.literal('startable'), person: id.optional() }),
	z.object({ want: z.literal('hasChat'), person: id }),
	z.object({ want: z.literal('find'), account: id, query: z.string().trim().max(100) }),
	z.object({
		want: z.literal('start'),
		id: z.uuid(),
		account: id,
		people: z.array(id).max(100),
		/** Someone found on the network, or typed, who may not be a saved contact. */
		others: z
			.array(
				z.object({
					name: z.string().trim().min(1).max(200),
					phone: z.string().trim().max(40).optional(),
					username: z.string().trim().max(64).optional()
				})
			)
			.max(100)
			.default([]),
		title: z.string().trim().max(300).default(''),
		text: z.string().trim().min(1).max(10_000)
	}),
	z.object({
		want: z.literal('react'),
		conversation: id,
		message: id,
		key: z.string().min(1).max(32),
		on: z.boolean()
	}),
	z.object({
		want: z.literal('schedule'),
		id: z.uuid(),
		conversation: id,
		text: z.string().trim().max(10_000),
		file: z.boolean().optional(),
		voice,
		replyTo: id.optional(),
		at: z.coerce.date()
	}),
	z.object({ want: z.literal('reschedule'), id, at: z.coerce.date() }),
	z.object({ want: z.literal('sendWaiting'), id }),
	z.object({ want: z.literal('cancelSend'), id }),
	z.object({ want: z.literal('restoreSend'), id }),
	z.object({ want: z.literal('clearSend'), id }),
	z.object({ want: z.literal('channels') }),
	z.object({ want: z.literal('health') }),
	z.object({ want: z.literal('channel'), channel: channelName, on: z.boolean() }),
	z.object({
		want: z.literal('seen'),
		targets: z.array(z.object({ id, at: z.coerce.date() })).max(1000)
	}),
	z.object({
		want: z.literal('mark'),
		action: z.enum(MARKS),
		targets: z.array(z.object({ id, at: z.coerce.date() })).max(1000)
	}),
	z.object({ want: z.literal('restore'), marks: z.array(marks).max(1000) }),
	z.object({ want: z.literal('tidyCounts'), days }),
	z.object({ want: z.literal('tidy'), action: z.enum(TIDY), days }),
	z.object({ want: z.literal('noReplies'), id, on: z.boolean(), expect: z.boolean().optional() }),
	z.object({ want: z.literal('link'), identityId: id, personId: id, yes: z.boolean() }),
	z.object({ want: z.literal('contact'), identityId: id, name: z.string().trim().min(1).max(200) }),
	z.object({ want: z.literal('linked'), personId: id }),
	z.object({ want: z.literal('unlink'), identityId: id, personId: id }),
	z.object({ want: z.literal('linkable'), personId: id, query: z.string().trim().max(100) }),
	z.object({ want: z.literal('rematch'), personId: id })
]);

export const POST: RequestHandler = async ({ locals, request, url }) => {
	const user = locals.user;
	if (!user) error(401, 'Sign in first.');
	// Another website is refused for every route in the hook (`crossSite`).
	const isJson = request.headers.get('content-type')?.startsWith('application/json');
	if (!isJson) error(403, 'Not from this app.');
	if (!can(user, 'messaging')) error(403, 'You do not have access to that.');

	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const asked = parsed.data;
	if ((asked.want === 'send' || asked.want === 'schedule') && !asked.text && !asked.file) {
		error(400, 'Nothing to send.');
	}
	if ((asked.want === 'send' || asked.want === 'schedule') && asked.voice && !asked.file) {
		error(400, 'Nothing to send.');
	}
	const db = await getDb(dev);

	if (asked.want === 'inbox') {
		return json({
			...(await inbox(db, user.id, asked, { archived: true })),
			held: await heldNotice(db, user.id)
		});
	}
	if (asked.want === 'quoted') {
		return json({ messages: await messagesByRef(db, user.id, asked.refs) });
	}
	if (asked.want === 'around') return json(await messagesAround(db, user.id, asked));
	if (asked.want === 'hasChat') {
		return json({ has: await hasDirectChat(db, user.id, asked.person) });
	}
	if (asked.want === 'find') {
		if (!can(user, 'people')) error(403, 'You do not have access to that.');
		const reader = await readerFor(db, user.id).catch(() => undefined);
		if (!reader) return json({ people: [], searched: false });
		try {
			return json(await findPeople(db, user.id, reader, asked.account, asked.query));
		} catch {
			return json({ people: [], searched: false });
		}
	}
	if (asked.want === 'startable' || asked.want === 'start') {
		if (!can(user, 'people')) error(403, 'You do not have access to that.');
		const reader = await readerFor(db, user.id).catch(() => undefined);
		const sender = await senderFor(db, user.id);
		if (asked.want === 'startable') {
			const accounts = (await reader?.accounts().catch(() => [])) ?? [];
			return json({
				sending: !!sender,
				accounts: await Promise.all(
					accounts.map(async ({ accountId, channel }) => ({
						accountId,
						channel,
						starts: !!sender?.starts?.(accountId),
						/** Whether the network can be searched for someone who is not a contact. */
						finds: !!reader?.find,
						/** A one-to-one chat already there with the person asked about. */
						chat:
							asked.person && sender
								? (await directChat(db, user.id, asked.person, channel, sender))?.id
								: undefined
					}))
				)
			});
		}
		if (!reader || !sender) return json({ refused: 'Sending is off.' });
		try {
			const started = await startChat(
				db,
				user.id,
				{
					id: asked.id,
					accountId: asked.account,
					personIds: asked.people,
					others: asked.others,
					title: asked.title,
					text: asked.text
				},
				sender,
				reader,
				(chatId, accountId, personId) => bringIn(db, user.id, reader, chatId, accountId, personId)
			);
			if (started.sent) readSoon();
			return json(started);
		} catch (caught) {
			if (caught instanceof Refused) return json({ refused: caught.message });
			throw caught;
		}
	}
	if (asked.want === 'chat') {
		const page = await chat(db, user.id, asked);
		if (asked.before) return json(page);
		const beeper = await senderFor(db, user.id);
		if (beeper) await refresh(db, user.id, beeper);
		// The same chats the messages came from: a group's never mix into a person's.
		const shown = page.conversations
			.filter((c) =>
				asked.only ? asked.only.includes(c.id) : !asked.person || c.kind === 'direct'
			)
			.map((c) => c.id);
		// The channels here that a voice message can go on, so the box offers to record one.
		const voiceNotes = [...new Set(page.conversations.map((c) => c.channel))].filter((c) =>
			voiceNotesOn(c)
		);
		return json({ ...page, voiceNotes, outgoing: await outgoing(db, user.id, shown) });
	}
	// Only ever reached by your own tap: the checks above need your session and this app.
	if (
		asked.want === 'send' ||
		asked.want === 'react' ||
		asked.want === 'schedule' ||
		asked.want === 'reschedule' ||
		asked.want === 'sendWaiting' ||
		asked.want === 'cancelSend' ||
		asked.want === 'restoreSend'
	) {
		const beeper = await senderFor(db, user.id);
		// Cancelling must work even if sending has since been switched off.
		const stopping = asked.want === 'cancelSend';
		if (!beeper && !stopping) error(409, 'Sending is not set up.');
		try {
			if (asked.want === 'react') {
				const { conversation: conversationId, message: messageId, key, on } = asked;
				const done = await reactTo(db, user.id, { conversationId, messageId, key, on }, beeper!);
				readSoon();
				return json(done);
			}
			if (asked.want === 'cancelSend') await cancel(db, user.id, asked.id);
			else if (asked.want === 'restoreSend') await restore(db, user.id, asked.id);
			else if (asked.want === 'reschedule') {
				return json({ sent: await reschedule(db, user.id, asked.id, asked.at) });
			} else if (asked.want === 'schedule') {
				const { id: sendId, conversation: conversationId, text, file, voice, at, replyTo } = asked;
				const message = { id: sendId, conversationId, text, file, voice, at, replyToId: replyTo };
				return json({ sent: await scheduleMessage(db, user.id, message) });
			} else {
				const message =
					asked.want === 'send'
						? {
								id: asked.id,
								conversationId: asked.conversation,
								text: asked.text,
								file: asked.file,
								voice: asked.voice,
								replyToId: asked.replyTo
							}
						: undefined;
				const sent = message
					? await sendMessage(db, user.id, message, beeper!)
					: await sendWaiting(db, user.id, asked.id, beeper!);
				if (sent.state !== 'failed') readSoon();
				return json({ sent });
			}
			return json({});
		} catch (caught) {
			if (caught instanceof Refused) return json({ refused: caught.message });
			throw caught;
		}
	}
	if (asked.want === 'channels') return json({ channels: await channelStates(db, user.id) });
	if (asked.want === 'health') {
		const reader = await readerFor(db, user.id).catch(() => undefined);
		return json({ ...(await health(db, user.id, reader)), feed: feedState() });
	}
	if (asked.want === 'channel') {
		await setChannel(db, user.id, asked.channel, asked.on);
		// Turned on: read what was missed now, rather than at the next timer.
		if (asked.on) readSoon();
		return json({ channels: await channelStates(db, user.id) });
	}
	if (asked.want === 'clearSend') {
		await clearOutgoing(db, user.id, asked.id);
		return json({});
	}
	if (asked.want === 'seen') {
		const targets = asked.targets;
		const unread = new Set(
			await markSeen(
				db,
				user.id,
				targets.map((t) => t.id)
			)
		);
		// Not waited for: the screen is done whether or not the source hears.
		void syncRead(
			db,
			user.id,
			'read',
			targets.filter((t) => unread.has(t.id))
		);
		return json({});
	}
	if (asked.want === 'mark') {
		const before = await mark(db, user.id, asked.action, asked.targets);
		if (asked.action === 'read' || asked.action === 'unread') {
			syncMarkLater(db, user.id, asked.action, asked.targets);
		}
		return json({ before });
	}
	if (asked.want === 'tidyCounts') return json(await tidyCounts(db, user.id, asked.days));
	if (asked.want === 'tidy') {
		return json({ before: await tidy(db, user.id, asked.action, asked.days) });
	}
	if (asked.want === 'restore') {
		await restoreMarks(db, user.id, asked.marks);
		return json({});
	}
	if (asked.want === 'noReplies') {
		await setNoReplies(db, user.id, asked.id, asked.on, asked.expect);
		return json({});
	}
	if (!can(user, 'people')) error(403, 'You do not have access to that.');
	if (asked.want === 'linked') return json({ linked: await linkedTo(db, user.id, asked.personId) });
	if (asked.want === 'linkable') return json({ chats: await findChats(db, user.id, asked) });
	if (asked.want === 'rematch') {
		const done = await rematch(db, user.id, asked.personId);
		if (done.changed) syncSoon(db, dev, user.id);
		return json(done);
	}
	const done =
		asked.want === 'contact'
			? await addContact(db, user.id, asked)
			: asked.want === 'unlink'
				? await unlink(db, user.id, asked)
				: await answerLink(db, user.id, asked);
	if (done && (asked.want !== 'link' || asked.yes)) syncSoon(db, dev, user.id);
	return json({ done });
};

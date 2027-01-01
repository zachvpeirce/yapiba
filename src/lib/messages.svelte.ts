/** Asking the server for parts of the message history. */
import type {
	ChatPage,
	InboxPage,
	InboxQuery,
	Linkable,
	Linked,
	Mark,
	Marks,
	Outgoing,
	Tidy
} from './inbox.ts';
import type { MessageRef } from './automations/runs.ts';
import type { Message } from './types.ts';
import type { ChatQuery } from './server/messages.ts';

/** Screens read this to know when to ask again. */
export const fresh = $state({ tick: 0 });

export const askAgain = () => fresh.tick++;

const DATES = [
	'at',
	'lastAt',
	'theirAt',
	'seenAt',
	'noReplyAt',
	'needsReplyAt',
	'wantedAt',
	'sendAt'
];

async function ask<T>(body: object): Promise<T> {
	const sent = JSON.stringify(body);
	const response = await fetch('/api/messages', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: sent,
		// Lets a small request finish while the page is closing. Browsers refuse a big one.
		keepalive: sent.length < 60_000
	});
	if (!response.ok) throw new Error(String(response.status));
	return JSON.parse(await response.text(), (key, value) =>
		DATES.includes(key) && typeof value === 'string' ? new Date(value) : value
	);
}

export const askInbox = (query: InboxQuery) => ask<InboxPage>({ want: 'inbox', ...query });

export const askChat = (query: ChatQuery) => ask<ChatPage>({ want: 'chat', ...query });

/** The messages behind ids a run or an item kept. */
export const askQuoted = (refs: MessageRef[]) =>
	ask<{ messages: Message[] }>({ want: 'quoted', refs });

/** A chat as it stood when something was made from it. */
export const askAround = (from: { conversationId: string; ids: string[]; until: Date }) =>
	ask<{ messages: Message[]; missing: boolean }>({ want: 'around', ...from });

export const askSeen = (targets: { id: string; at: Date }[]) => ask({ want: 'seen', targets });

export const askMark = (action: Mark, targets: { id: string; at: Date }[]) =>
	ask<{ before: Marks[] }>({ want: 'mark', action, targets });

/** In parts, as a tidy can change thousands. */
export async function askRestore(marks: Marks[]) {
	for (let from = 0; from < marks.length; from += 1000) {
		await ask({ want: 'restore', marks: marks.slice(from, from + 1000) });
	}
}

export const askTidyCounts = (days: number) =>
	ask<Record<Tidy, number>>({ want: 'tidyCounts', days });

export const askTidy = (action: Tidy, days: number) =>
	ask<{ before: Marks[] }>({ want: 'tidy', action, days });

export const askNoReplies = (id: string, on: boolean, expect?: boolean) =>
	ask({ want: 'noReplies', id, on, expect });

export const askLink = (identityId: string, personId: string, yes: boolean) =>
	ask<{ done: boolean }>({ want: 'link', identityId, personId, yes });

export const askContact = (identityId: string, name: string) =>
	ask<{ done: boolean }>({ want: 'contact', identityId, name });

type Voice = { waveform: number[] };

/** `id` stays the same for a retry of the same tap, so it cannot send twice. */
export const askSend = (
	id: string,
	conversation: string,
	text: string,
	file = false,
	replyTo?: string,
	/** Set when the file is a recording, to go as a voice message. */
	voice?: Voice
) =>
	ask<{ sent?: Outgoing; refused?: string }>({
		want: 'send',
		id,
		conversation,
		text,
		file,
		replyTo,
		voice
	});

export type Startable = {
	sending: boolean;
	accounts: {
		accountId: string;
		channel: string;
		starts: boolean;
		/** The network can be searched for people who are not saved contacts. */
		finds?: boolean;
		chat?: string;
	}[];
};

/** Someone found on a network, or typed, to start a chat with. */
export type Found = {
	name: string;
	phone?: string;
	username?: string;
	/** The saved contact this is. */
	personId?: string;
	/** Why they must not be written to. */
	refused?: string;
};

/** People on one network matching what was typed. The words go to the network and nowhere else. */
export const askFind = (account: string, query: string) =>
	ask<{ people: Found[]; typed?: Found; searched: boolean }>({ want: 'find', account, query });

export const askStartable = (person?: string) => ask<Startable>({ want: 'startable', person });

export const askHasChat = (person: string) => ask<{ has: boolean }>({ want: 'hasChat', person });

/** `id` stays the same for a retry of the same tap, so one chat is never made twice. */
export const askStart = (start: {
	id: string;
	account: string;
	people: string[];
	others?: { name: string; phone?: string; username?: string }[];
	title: string;
	text: string;
}) =>
	ask<{
		conversationId?: string;
		existing?: boolean;
		refused?: string;
		made?: boolean;
		unsure?: boolean;
		none?: boolean;
	}>({ want: 'start', ...start });

/** Your reaction on a message, or taking it off. Only your tap calls this. */
export const askReact = (conversation: string, message: string, key: string, on: boolean) =>
	ask<{ myReactions?: string[]; refused?: string }>({
		want: 'react',
		conversation,
		message,
		key,
		on
	});

/** Where a file you are sending can be seen again. */
export const outboxFileUrl = (id: string) => `/api/messages/file?outbox=${encodeURIComponent(id)}`;

/** Hands the server a file you chose, to go with the message of the same id. */
export async function askUpload(id: string, file: File): Promise<{ refused?: string }> {
	const response = await fetch(outboxFileUrl(id), {
		method: 'PUT',
		headers: {
			'content-type': 'application/octet-stream',
			'x-file-name': encodeURIComponent(file.name),
			'x-file-type': file.type
		},
		body: file
	});
	if (response.status === 413) return { refused: 'That file is too big to send from here.' };
	if (!response.ok) throw new Error(String(response.status));
	return response.json();
}

export const askClearSend = (id: string) => ask({ want: 'clearSend', id });

type Answer = { sent?: Outgoing; refused?: string };

export const askSchedule = (
	id: string,
	conversation: string,
	text: string,
	at: Date,
	file = false,
	replyTo?: string,
	voice?: Voice
) => ask<Answer>({ want: 'schedule', id, conversation, text, at, file, replyTo, voice });

export const askReschedule = (id: string, at: Date) => ask<Answer>({ want: 'reschedule', id, at });

export const askSendWaiting = (id: string) => ask<Answer>({ want: 'sendWaiting', id });

export const askCancelSend = (id: string) => ask<Answer>({ want: 'cancelSend', id });

export const askRestoreSend = (id: string) => ask<Answer>({ want: 'restoreSend', id });

export const askLinked = (personId: string) =>
	ask<{ linked: Linked[] }>({ want: 'linked', personId });

export const askLinkable = (personId: string, query: string) =>
	ask<{ chats: Linkable[] }>({ want: 'linkable', personId, query });

export const askRematch = (personId: string) =>
	ask<{ added: Linked[]; changed: boolean }>({ want: 'rematch', personId });

export const askUnlink = (identityId: string, personId: string) =>
	ask<{ done: boolean }>({ want: 'unlink', identityId, personId });

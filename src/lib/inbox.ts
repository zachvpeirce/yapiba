/**
 * The shapes of the Messages list and a conversation. The list is filtered and searched on the
 * server, 50 at a time (`server/messages.ts`).
 */
import type { VoiceDetails } from './voice.ts';
import type { Channel, Conversation, Message } from './types.ts';

/** One at a time. `written` is anything waiting to be sent: a draft, a scheduled or a suggested message. */
/** While searching, the first rank of a chat that needed a message to match, not just a name. */
export const SAID = 6;

export type View = '' | 'unread' | 'unanswered' | 'written';
/** Which of those, when only one kind is wanted. */
export type Written = '' | 'drafted' | 'scheduled' | 'suggested';

export type InboxFilter = {
	kind: Conversation['kind'] | 'all';
	channel: Channel | 'all';
	view: View;
	/** Only counts while the view is `written`. */
	written: Written;
	search: string;
};

export const NO_FILTER: InboxFilter = {
	kind: 'all',
	channel: 'all',
	view: '',
	written: '',
	search: ''
};

export type InboxQuery = Pick<InboxFilter, 'kind' | 'channel' | 'search'> & {
	unread: boolean;
	unanswered: boolean;
	/** Only conversations with a pending scheduled message. */
	scheduled?: boolean;
	/** Only these conversations. */
	only?: string[];
	/** Only these conversations, which hold a draft or suggestion, and any with a scheduled message. */
	written?: string[];
	/** The conversation on screen, listed even if the filters would drop it. */
	open?: string;
	/** Carry on after this row: its chat's latest activity, and its rank while searching. */
	before?: { at: Date; id: string; rank?: number };
	limit?: number;
};

/** What the Messages list asks for. Drafts live on the screen, so it says which chats have one. */
export function inboxQuery(
	filter: InboxFilter,
	drafted: string[],
	suggested: string[]
): InboxQuery {
	const { kind, channel, view, search } = filter;
	const one = view === 'written' ? filter.written : '';
	return {
		kind,
		channel,
		search,
		unread: view === 'unread',
		unanswered: view === 'unanswered',
		...(one === 'scheduled' && { scheduled: true }),
		...(one === 'drafted' && { only: drafted }),
		...(one === 'suggested' && { only: suggested }),
		...(view === 'written' && !one && { written: [...new Set([...drafted, ...suggested])] })
	};
}

export type InboxRow = {
	conversation: Conversation;
	/** The newest message, or the newest one a search matched. */
	message: Pick<Message, 'senderId' | 'senderName' | 'text' | 'at' | 'deleted'>;
	/** Only the date of last contact is kept. */
	dateOnly: boolean;
	/** While searching: how close the match is, lowest first. */
	rank?: number;
	/** The next message waiting to go, when the list was asked for what is written. */
	scheduled?: { text: string; at: Date };
};

export type InboxPage = {
	rows: InboxRow[];
	more: boolean;
	/** Matching the filters, and in all. */
	total: number;
	all: number;
	channels: Channel[];
	/** Why messages stopped arriving, if they have. */
	trouble?: string;
	/** Scheduled messages waiting for you, and where the first one is. */
	held?: { count: number; conversationId: string; kind: Conversation['kind']; personId?: string };
};

export type ChatPage = {
	/** The person's conversations, or the one asked for; most recent first. */
	conversations: Conversation[];
	/** Oldest first. */
	messages: Message[];
	older: boolean;
	/** What you sent from here lately. */
	outgoing?: Outgoing[];
	/** Which source these chats come from, so screens name it right. */
	source?: 'beeper' | 'matrix';
};

/** A message you asked to send, and how far it got. */
export type Outgoing = {
	id: string;
	conversationId: string;
	text: string;
	/** The message it answers. */
	replyToId?: string;
	/** The file going with it. */
	file?: { name: string; mimeType: string; bytes: number; voice?: VoiceDetails };
	at: Date;
	/** 'held' is a scheduled one that did not go and waits for you. */
	state: 'scheduled' | 'held' | 'sending' | 'sent' | 'failed' | 'unknown';
	/** Scheduled ones: the time you picked, and when it goes. */
	wantedAt?: Date;
	sendAt?: Date;
	/** The stored message this became, once it is read back. */
	messageId?: string;
	problem?: string;
};

/** What can be set on one or many conversations at once. */
export const MARKS = ['read', 'unread', 'noReply', 'needsReply'] as const;
export type Mark = (typeof MARKS)[number];

/** Changes made to every old chat at once, for what a backfill brings in. */
export const TIDY = ['read', 'noReply'] as const;
export type Tidy = (typeof TIDY)[number];

/** How old is old, in days. */
export const AGES = [30, 90, 365] as const;

/** How a conversation was marked before, so Undo can put it back exactly. */
export type Marks = {
	id: string;
	seenAt: Date | null;
	markedUnread: boolean;
	noReplyAt: Date | null;
	needsReplyAt: Date | null;
};

/** A sender in messages linked to a contact. No `handle` when the network gives none. */
export type Linked = { identityId: string; channel: Channel; name: string; handle?: string };

/** A one-to-one chat offered for linking to a contact. */
export type Linkable = Linked & {
	/** A short piece of the newest message. */
	text: string;
	lastAt?: Date;
	/** Whose it is already, when it is another contact's. */
	contactId?: string;
};

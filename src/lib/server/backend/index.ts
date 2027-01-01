/**
 * The one shape the app asks of a message source. Beeper is the first (`beeper.ts`), Matrix the
 * second (`server/matrix/`). Only types and errors here, so any implementation can import it.
 *
 * Reading and sending are two objects on purpose: what reads has no way to send, and a sender
 * exists only where the owner has switched sending on. Only `server/outbox.ts` calls a sender.
 *
 * Nothing here may put message text, tokens or a server's own words in an error or a log.
 */
import type { Channel, StoredAttachment } from '../../types.ts';
import type { VoiceDetails } from '../../voice.ts';
import type { Db } from '../db/index.ts';

export type BackendId = 'beeper' | 'matrix';

/** One connected account on one network. An account the app does not read is not listed. */
export type BackendAccount = {
	/** A backend other than Beeper starts it with its id and a colon: `matrix:`. */
	accountId: string;
	/** For showing. */
	network: string;
	channel: Channel;
	/** `working` is still catching up; `attention` needs the owner to sign in again. */
	state: 'ok' | 'working' | 'attention';
	/** The source's own word for the state. Kept, never shown. */
	status?: string;
};

export type AccountHealth = BackendAccount & {
	/** Our words for the state. */
	text: string;
};

export type BackendHealth = {
	/** `token`: sign in again. `down`: not answering. `trouble`: an unusable answer. */
	state: 'ok' | 'token' | 'down' | 'trouble';
	/** Our words, safe to show. */
	text: string;
	accounts: AccountHealth[];
};

export type BackendPerson = {
	/** The network's id for them, as `senderId` is on their messages. */
	id: string;
	fullName?: string;
	username?: string;
	phoneNumber?: string;
	isSelf?: boolean;
};

export type BackendChat = {
	/** What every other call takes as `chatId`. */
	id: string;
	accountId: string;
	type: 'single' | 'group';
	title?: string;
	/** ISO time. */
	lastActivity?: string;
	unreadCount?: number;
	/** The longest voice message it takes. Absent when it takes none. */
	voiceSeconds?: number;
	/** Everyone in it, you included (`isSelf`), which is how your own reactions are told apart. */
	participants: BackendPerson[];
};

export type BackendMessage = {
	/** Lasting: the same message must keep the same id every time it is read. */
	id: string;
	senderId?: string;
	senderName?: string;
	fromMe: boolean;
	/** An invalid date leaves the message out. */
	at: Date;
	/** Plain words, never markup to be rendered, and no zero bytes. */
	text: string;
	/** A reaction sent as a message of its own. */
	reaction: boolean;
	/** Reactions on this message. */
	reactions: { key: string; senderId?: string }[];
	replyToId?: string;
	edited: boolean;
	deleted: boolean;
	/** Not to be shown or stored. */
	hidden: boolean;
	attachments: StoredAttachment[];
	/** Read and delivery reports, read by `receipts.ts`. Leave out where the network says nothing. */
	seen?: boolean | string | Record<string, boolean | string>;
	sendStatus?: { status?: string; deliveredToUsers?: string[] };
};

export type ChatPage = {
	chats: BackendChat[];
	/** Pass back for the next page. Absent on the last. */
	next?: string;
};

export type MessagePage = {
	messages: BackendMessage[];
	/** Whether the source says there are older ones now. */
	more: boolean;
	/**
	 * Pass back to `messages` for the page before this one. It is stored and used in later runs, so
	 * it must stay good after a restart. It may be given when `more` is false: the source may
	 * fetch older history later.
	 */
	older?: string;
};

export type ContactPage = { people: BackendPerson[]; next?: string };

export type LiveHandlers = {
	/** Something in this chat is new or different. It says what to read, nothing more. */
	changed(chatId: string): void;
	/** Listening has started: anything could have happened while it was not. */
	connected(): void;
	disconnected?(): void;
	/** A try to listen did not work. `reason` is in our own words and holds no token. */
	failed?(reason: string): void;
};

export type Live = { close(): void };

/** Reads, and nothing else: it must not send, react or mark anything read. */
export interface MessageReader {
	readonly id: BackendId;
	/** Never throws for a source that is away or refusing: that is what `state` says. */
	health(): Promise<BackendHealth>;
	accounts(): Promise<BackendAccount[]>;
	/** Every chat, a page at a time. */
	chats(cursor?: string): Promise<ChatPage>;
	chat(chatId: string): Promise<BackendChat>;
	/** An account's contact list, where the chats alone do not give phone numbers. */
	contacts?(accountId: string, cursor?: string): Promise<ContactPage>;
	/**
	 * Looks people up on one network by a name, number or username, for starting a chat. Only
	 * asks; never throws for what a query finds nothing. Absent where the source cannot.
	 */
	find?(accountId: string, query: string): Promise<BackendPerson[]>;
	/** The newest page without `older`; the page before with it. */
	messages(chatId: string, older?: string): Promise<MessagePage>;
	message(chatId: string, messageId: string): Promise<BackendMessage>;
	/**
	 * A file named by an attachment (`id`, `url` or `posterUrl`), fetched when viewed and never
	 * kept. `range` asks for part of it: answer 206 with `content-range` if it is honoured.
	 */
	file(ref: string, range?: string): Promise<Response>;
	/** Reconnects by itself until closed. Missed events are covered by the timed read. */
	live(handlers: LiveHandlers): Live;
}

export type NewChat = {
	accountId: string;
	/** `name` is the contact's, only for saying who could not be found. */
	members: { name: string; phone?: string; username?: string }[];
	/** True for a group, which is a new one even if one with these people exists. */
	group: boolean;
	title?: string;
};

export type SendState = 'sending' | 'sent' | 'failed';
export type Upload = { name: string; mimeType: string; data: Uint8Array };
/** A file already given to the source, and what to call it. */
export type Attached = {
	uploadID: string;
	fileName: string;
	mimeType: string;
	/** Set when it is to go as a voice message. */
	voice?: VoiceDetails;
};

/**
 * Hands over, once. A sender never retries a send by itself, and says `notSent` only when it is
 * certain nothing went: the outbox may try again on that word alone.
 */
export interface MessageSender {
	/** Gives the source a file to hold for a moment. Nothing is sent by this. */
	upload(file: Upload): Promise<string>;
	/** Hands over one message. It need not be delivered when this returns. */
	send(
		chatId: string,
		text: string,
		attachment?: Attached,
		/** The message this answers. */
		replyTo?: string,
		/** The outbox id, the same for one message however often it is tried. */
		key?: string
	): Promise<{ chatId: string; pendingId: string }>;
	/** Puts your reaction on a message, or takes it off. A repeat must change nothing. */
	react(chatId: string, messageId: string, key: string, on: boolean): Promise<void>;
	/**
	 * Marks a chat read up to a message, which the network may tell the others. A repeat must
	 * change nothing. Absent means the source cannot.
	 */
	markRead?(chatId: string, messageId: string): Promise<void>;
	/** Marks a chat unread for you. It takes no read receipt back. */
	markUnread?(chatId: string): Promise<void>;
	/** Whether a stored chat with this account id is one this can send in. */
	owns?(accountId: string): boolean;
	/** Whether a chat can be started on this account. Absent means none can. */
	starts?(accountId: string): boolean;
	/**
	 * Makes a chat with these people, once, sending nothing. Neither source can be asked twice:
	 * it says `notSent` only when it is certain that nothing was made.
	 */
	startChat?(chat: NewChat): Promise<{ chatId: string }>;
	/** How a handed-over message is doing, and its lasting id once there is one. */
	check(chatId: string, pendingId: string): Promise<{ state: SendState; messageId?: string }>;
}

/** A source of messages: whether the owner has connected it, and what to read and send with. */
export interface MessageBackend {
	readonly id: BackendId;
	/** Whether a stored chat with this account id is this backend's to read and send in. */
	owns(accountId: string): boolean;
	connected(db: Db, ownerId: string): Promise<boolean>;
	/** Undefined when not connected, and always with practice data. */
	reader(db: Db, ownerId: string): Promise<MessageReader | undefined>;
	/** Undefined unless the owner has switched sending on, and always with practice data. */
	sender(db: Db, ownerId: string): Promise<MessageSender | undefined>;
	/**
	 * Reads with what sends, where there is nothing else to read with: only for asking whether
	 * they have written before a scheduled message goes.
	 */
	sendingReader?(db: Db, ownerId: string): Promise<MessageReader | undefined>;
}

/** Safe to show and to log. */
// No parameter properties here: `auth:reset` runs this as Node reads TypeScript, which has none.
export class BackendError extends Error {
	/** Nothing else will work either, so stop the run. */
	readonly fatal: boolean;
	/** Why, where it is worth telling apart: the token is no good, or the source is not there. */
	readonly reason?: 'token' | 'down';

	constructor(message: string, fatal = false, reason?: 'token' | 'down') {
		super(message);
		this.fatal = fatal;
		this.reason = reason;
	}
}

/** Safe to show and to log. */
export class SendError extends Error {
	/** True only when it certainly did not go. Otherwise it may have. */
	readonly notSent: boolean;

	constructor(message: string, notSent: boolean) {
		super(message);
		this.notSent = notSent;
	}
}

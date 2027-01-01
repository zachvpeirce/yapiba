import type { ContactFields } from './contact.ts';

/**
 * A messaging channel name (e.g. 'WhatsApp', 'Google Voice', or any network reported by Beeper).
 * Known network capabilities and fallbacks live in `src/lib/channels.ts`.
 */
export type Channel = string;

/** The name of one of the owner's tiers (`tiers.ts`). */
export type Tier = string;

export type ChannelIdentity = {
	id: string;
	channel: Channel;
	handle: string;
	preferred: boolean;
	/** False when it was only matched by name and a person has not checked it. */
	confirmed: boolean;
};

/** `by` is the agent that proposed it and you approved: agent words are told apart from yours. */
export type Note = { id: string; text: string; at: Date; by?: string };

/** A contact: the Google-shaped fields, plus what only Yapiba knows. */
export type Person = ContactFields & {
	id: string;
	/** Set once imported, so a later import updates this person instead of adding another. */
	google?: { resourceName?: string; etag?: string };
	tier: Tier;
	about: string;
	doNotContact?: boolean;
	/** The number you chose to reply to, when they have several. */
	mainNumber?: string;
	/** Their messages never wait for an answer from you. */
	noReplies?: boolean;
	/** Optional keep-in-touch interval in days; overrides the tier default. 0 means never. */
	keepInTouchDays?: number;
	/** Set means hidden, along with their tasks, until restored. */
	archivedAt?: Date;
	identities: ChannelIdentity[];
	notes: Note[];
};

export type Conversation = {
	id: string;
	/** The longest voice message it takes. Absent when it takes none. */
	voiceSeconds?: number;
	channel: Channel;
	kind: 'direct' | 'group';
	/** Groups only. */
	title?: string;
	/** One-to-one only: their number or username there. */
	handle?: string;
	/** Contacts in it. Someone not linked to a contact yet is in `unknown` instead. */
	participantIds: string[];
	/** Not opened yet, here or where the message came from. */
	unread?: boolean;
	/** One-to-one, they spoke last, and you have not said it needs no reply. */
	unanswered?: boolean;
	/** A scheduled message is pending in this conversation. */
	scheduled?: boolean;
	/** Their message asks for you soon: within an hour ('now') or a day. */
	soon?: 'now' | 'day';
	/** A rule marked the newest message as priority, which "priority only" alerts follow. */
	priority?: boolean;
	/** The rule behind a mark that still shows. */
	ruleMark?: Origin & { ruleId: string };
	/** The rules take this sender for a business or machine, so no reply is expected. */
	automated?: boolean;
	/** You said it needs a reply, which counts even where one is never expected. */
	flagged?: boolean;
	/** This conversation never needs a reply (a sender with no contact). */
	noReplies?: boolean;
	/** The newest message, or the last contact when only that date is kept. */
	lastAt?: Date;
	/** When someone else last wrote there. */
	theirAt?: Date;
	/** It came from a source that is not connected now, so nothing can be sent in it. */
	away?: boolean;
	unknown?: Unknown[];
};

/** A sender no contact is linked to. */
export type Unknown = {
	identityId: string;
	/** What the network calls them. */
	name: string;
	handle: string;
	/** Contacts they might be, waiting for you to say. */
	candidates: string[];
};

/** What a screen is told about a file. The file itself is asked for when it is shown. */
export type Attachment = {
	/** Beeper's: 'img', 'video', 'audio' or 'unknown'. */
	type: string;
	name?: string;
	mimeType?: string;
	bytes?: number;
	width?: number;
	height?: number;
	seconds?: number;
	gif?: boolean;
	sticker?: boolean;
	voice?: boolean;
	/** A video with a still picture to show first. */
	poster?: boolean;
};

/** As stored, with where Beeper keeps it. These addresses never go to a screen. */
export type StoredAttachment = Omit<Attachment, 'poster'> & {
	id?: string;
	url?: string;
	posterUrl?: string;
};

/** How far a message you sent has got. */
export type Receipt = 'sent' | 'delivered' | 'read';

/** The message a message answers, as much of it as is stored. */
export type Quote = {
	id: string;
	/** Whose it was: you, or the name of the sender where known. */
	mine: boolean;
	/** The sender, as `senderId` is on a message. */
	senderId?: string;
	senderName?: string;
	/** A short piece of the words, or a line about its attachment. Empty if not stored here. */
	text: string;
	deleted?: boolean;
};

export type Message = {
	id: string;
	conversationId: string;
	/** A person's id, 'me', or an unlinked sender's identity id. */
	senderId: string;
	/** What the network calls the sender. */
	senderName?: string;
	text: string;
	at: Date;
	/** The message is itself a reaction. */
	reaction?: boolean;
	/** Reactions put on this message, by anyone. */
	reactions?: string[];
	/** The ones among them that are yours. */
	myReactions?: string[];
	/** The message this one answers. */
	replyTo?: Quote;
	/** Only on your own messages, in a one-to-one chat on a channel with receipts. */
	receipt?: Receipt;
	edited?: boolean;
	/** The sender took it back. The text is kept. */
	deleted?: boolean;
	attachments?: Attachment[];
};

/** The rule run that made something. Kept on the item, as runs are pruned. */
export type Origin = {
	ruleName: string;
	runId: string;
	at: Date;
	/** The message or messages it came from, in the item's chat. None means not known. */
	messageIds?: string[];
	/** About the contact, whatever the chat: its chat is only where the source is. */
	aboutPerson?: boolean;
};

/** A rule's mark on a chat. `messageAt` is the message it was about. */
export type RuleMark = Origin & { ruleId: string; messageAt: Date };

export type Draft = {
	id?: string;
	conversationId: string;
	personId?: string;
	text: string;
	why: string;
	/** Who suggested it (rule or local agent name). */
	by?: string;
	ruleId?: string;
	origin?: Origin;
	createdAt?: Date;
	basedOnMessageAt?: Date;
	/** Legacy practice-data flag. Real drafts are edited in the composer and sent only on user tap. */
	approved?: boolean;
};

export type TaskSource = 'manual' | 'rule' | 'agent';

export type Priority = 'High' | 'Medium' | 'Low';
export type Status = 'todo' | 'done' | 'wont-do';

/** 'own' is a task you added yourself. 'proposal' is an agent's suggestion, waiting for your tap. */
export type TaskType = 'reply' | 'follow-up' | 'reach-out' | 'identity' | 'own' | 'proposal';

/**
 * What an agent asks for. Nothing changes until you tap Apply; the change is then made by your
 * own screen, like any edit of yours. Decline closes it as "won't do".
 */
export type Proposal = {
	/** The agent's name, as it was when it asked. */
	by: string;
	kind: 'task' | 'note' | 'tier' | 'rule' | 'local-agent' | 'settings';
	/** A note to add to the person. */
	note?: string;
	/** The tier to give the person. */
	tier?: Tier;
	/** A proposed YAML automation rule (new or edit). */
	ruleId?: string;
	ruleYaml?: string;
	/** A proposed local agent or settings change, as JSON. Checked again when applied. */
	changeJson?: string;
};

export type Task = {
	id: string;
	type: TaskType;
	/** The entity to act on: a person, and where relevant one conversation with them. */
	personId?: string;
	conversationId?: string;
	title: string;
	reason: string;
	/** Who created this task: the user, an automation rule, or an agent. */
	source?: TaskSource;
	/** The automation rule id that created this task, if any. */
	ruleId?: string;
	/** The run that created it. */
	origin?: Origin;
	/** Deterministic deduplication key so rules never open duplicate tasks. */
	dedupeKey?: string;
	/** Who acts next: 'me' or an agent's id. */
	assignee: string;
	priority: Priority;
	/** Since when it has been waiting. Only used for ordering. */
	since: Date;
	/** A date you chose, as YYYY-MM-DD in the home time zone. */
	dueOn?: string;
	opener?: string;
	status: Status;
	/** When status or snooze last changed, so lists can surface freshly-moved tasks across reloads. */
	statusChangedAt?: Date;
	/** In the future means the task is snoozed: still open, but not asking for attention. */
	snoozedUntil?: Date;
	/** Snoozed only until they write, or `snoozedUntil` if that comes first. */
	wakeOnReply?: boolean;
	/** Set means hidden until restored. */
	archivedAt?: Date;
	/** Only on a task of type 'proposal'. */
	proposal?: Proposal;
};

import type { DecisionScore, MessageRef, RunOutcome } from '../../automations/runs.ts';
import type { Origin, RuleMark } from '../../types.ts';
import {
	boolean,
	customType,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex
} from 'drizzle-orm/pg-core';
import type { Outgoing } from '../../inbox.ts';
import type { DevicePrefs } from '../../alerts.ts';
import type { Receipt, StoredAttachment } from '../../types.ts';

const bytes = customType<{ data: Uint8Array }>({ dataType: () => 'bytea' });

const at = (name: string) => timestamp(name, { withTimezone: true });
const stamps = () => ({
	createdAt: at('created_at').notNull().defaultNow(),
	updatedAt: at('updated_at').notNull().defaultNow()
});

// The first four tables are the shape Better Auth expects. No passwords are used.
export const user = pgTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: boolean('email_verified').notNull().default(false),
	image: text('image'),
	...stamps()
});

const userId = (name: string) =>
	text(name)
		.notNull()
		.references(() => user.id, { onDelete: 'cascade' });

export const session = pgTable('session', {
	id: text('id').primaryKey(),
	userId: userId('user_id'),
	token: text('token').notNull().unique(),
	expiresAt: at('expires_at').notNull(),
	ipAddress: text('ip_address'),
	userAgent: text('user_agent'),
	...stamps()
});

export const account = pgTable('account', {
	id: text('id').primaryKey(),
	userId: userId('user_id'),
	accountId: text('account_id').notNull(),
	providerId: text('provider_id').notNull(),
	accessToken: text('access_token'),
	refreshToken: text('refresh_token'),
	idToken: text('id_token'),
	accessTokenExpiresAt: at('access_token_expires_at'),
	refreshTokenExpiresAt: at('refresh_token_expires_at'),
	scope: text('scope'),
	password: text('password'),
	...stamps()
});

export const verification = pgTable('verification', {
	id: text('id').primaryKey(),
	identifier: text('identifier').notNull(),
	value: text('value').notNull(),
	expiresAt: at('expires_at').notNull(),
	...stamps()
});

// App data. Every row has an owner; ids are only unique per owner, so one user's
// write can never land on another's row. `version` stops a stale screen overwriting.

/** A contact with its channels and notes. Split those out when messages need to match them. */
export const person = pgTable(
	'person',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		data: jsonb('data').notNull(),
		version: integer('version').notNull().default(1),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

export const task = pgTable(
	'task',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		data: jsonb('data').notNull(),
		version: integer('version').notNull().default(1),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

// Google Contacts sync. Written only by the server; none of it goes to the browser as is.

export const googleConnection = pgTable('google_connection', {
	ownerId: userId('owner_id').primaryKey(),
	/** Encrypted. */
	refreshToken: text('refresh_token').notNull(),
	/** False until the first-run preview has been accepted. */
	enabled: boolean('enabled').notNull().default(false),
	syncToken: text('sync_token'),
	/** The user's labels: resource name to name. */
	groups: jsonb('groups').$type<Record<string, string>>().notNull().default({}),
	/** Answers to "is this the same person?". */
	decisions: jsonb('decisions').$type<Record<string, string>>().notNull().default({}),
	report: jsonb('report'),
	lastRunAt: at('last_run_at'),
	lastError: text('last_error'),
	...stamps()
});

export const googleContact = pgTable(
	'google_contact',
	{
		ownerId: userId('owner_id'),
		resourceName: text('resource_name').notNull(),
		/** The record as Google last sent it. */
		record: jsonb('record').notNull(),
		deleted: boolean('deleted').notNull().default(false),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.resourceName] })]
);

// Messages. Written only by the server; autosave never touches them. See docs/MESSAGES.md.

/** A handle seen in messages, and the contact it belongs to once linked. */
export const channelIdentity = pgTable(
	'channel_identity',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		channel: text('channel').notNull(),
		/** As shown: a number or username. */
		handle: text('handle').notNull(),
		/** E.164, or lowercased without `@`; `id:...` when there is neither. */
		normalised: text('normalised').notNull(),
		/** What the network calls them. */
		name: text('name').notNull().default(''),
		/** The person here, once linked. */
		contactId: text('contact_id'),
		confirmed: boolean('confirmed').notNull().default(false),
		/** The handle has been seen on the contact, so its absence means you removed it. */
		onContact: boolean('on_contact').notNull().default(false),
		/** Contacts it might be, waiting for you to say. */
		candidates: jsonb('candidates').$type<string[]>().notNull().default([]),
		/** Contacts you said no to. Never suggested or linked by itself again. */
		rejected: jsonb('rejected').$type<string[]>().notNull().default([]),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		uniqueIndex('channel_identity_handle').on(t.ownerId, t.channel, t.normalised),
		index('channel_identity_contact').on(t.ownerId, t.contactId)
	]
);

export const conversation = pgTable(
	'conversation',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		accountId: text('account_id').notNull(),
		chatId: text('chat_id').notNull(),
		channel: text('channel').notNull(),
		kind: text('kind').$type<'direct' | 'group'>().notNull(),
		title: text('title').notNull().default(''),
		lastActivity: at('last_activity'),
		unreadCount: integer('unread_count').notNull().default(0),
		/** The longest voice message the source says it takes. Null when it takes none. */
		voiceSeconds: integer('voice_seconds'),
		/** The newest message you have had on screen here. */
		seenAt: at('seen_at'),
		/** You said the messages up to here need no reply. Anything newer waits again. */
		noReplyAt: at('no_reply_at'),
		/** You asked for a reply to be owed. Lasts until anything newer is said. */
		needsReplyAt: at('needs_reply_at'),
		/** You marked it unread. Cleared by reading it. */
		markedUnread: boolean('marked_unread').notNull().default(false),
		/** Never needs a reply. For a sender with no contact; a contact has its own setting. */
		noReplies: boolean('no_replies').notNull().default(false),
		// A summary of the messages, so the list does not have to read them.
		lastMessageAt: at('last_message_at'),
		lastText: text('last_text').notNull().default(''),
		lastSenderId: text('last_sender_id'),
		/** Null when only the date of last contact is kept. */
		lastFromMe: boolean('last_from_me'),
		lastDeleted: boolean('last_deleted').notNull().default(false),
		theirLastAt: at('their_last_at'),
		// What the rules in `classify/reply.ts` make of their messages since you last answered.
		/** How soon they ask for you; null when nothing is pressing. */
		soon: text('soon').$type<'now' | 'day'>(),
		/** A rule (`conversation.flag` with `priority`) marked the message at this time as priority. */
		priorityAt: at('priority_at'),
		/** The rule that last marked it, and the message that was newest then. */
		ruleMark: jsonb('rule_mark').$type<RuleMark>(),
		/** Looks like a business or machine (`classify/automated.ts`), and you never wrote here. */
		automated: boolean('automated').notNull().default(false),
		/** You asked to expect replies here, which beats `automated`. */
		expectReplies: boolean('expect_replies').notNull().default(false),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		uniqueIndex('conversation_chat').on(t.ownerId, t.accountId, t.chatId),
		index('conversation_recent').on(t.ownerId, t.lastMessageAt, t.id)
	]
);

/**
 * Each time you say whether something needs a reply, and what the app showed just before: the
 * record to check and tune the rules against (`server/decisions.ts`). Never holds message text,
 * and rows are only added or marked undone.
 */
export const replyDecision = pgTable(
	'reply_decision',
	{
		ownerId: userId('owner_id'),
		id: integer('id').generatedAlwaysAsIdentity(),
		decidedAt: at('decided_at').notNull().defaultNow(),
		action: text('action').$type<'noReply' | 'needsReply' | 'never' | 'expect'>().notNull(),
		/** One chat at a time, or "No reply needed" for every old chat at once. */
		how: text('how').$type<'tap' | 'bulk'>().notNull().default('tap'),
		/** Null when "never" was set on a contact rather than a chat. */
		conversationId: text('conversation_id'),
		contactId: text('contact_id'),
		/** When the newest message was said, which finds it again. */
		messageAt: at('message_at'),
		channel: text('channel'),
		kind: text('kind').$type<'direct' | 'group'>(),
		/** One to one: whether they were a saved contact, and their tier, at the time. */
		saved: boolean('saved'),
		tier: text('tier'),
		/** Whether the app was showing this as waiting for a reply. */
		showedWaiting: boolean('showed_waiting'),
		automated: boolean('automated'),
		soon: text('soon').$type<'now' | 'day'>(),
		/** `RULES` in `classify/reply.ts` at the time. */
		rules: integer('rules').notNull(),
		/** You took it back, so it does not count. */
		undoneAt: at('undone_at')
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		index('reply_decision_conversation').on(t.ownerId, t.conversationId)
	]
);

export const participant = pgTable(
	'participant',
	{
		ownerId: userId('owner_id'),
		conversationId: text('conversation_id').notNull(),
		identityId: text('identity_id').notNull()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.conversationId, t.identityId] }),
		index('participant_identity').on(t.ownerId, t.identityId)
	]
);

export const message = pgTable(
	'message',
	{
		ownerId: userId('owner_id'),
		conversationId: text('conversation_id').notNull(),
		/** Beeper's message id. */
		id: text('id').notNull(),
		/** Null when you sent it. */
		senderId: text('sender_id'),
		fromMe: boolean('from_me').notNull().default(false),
		at: at('at').notNull(),
		/** Kept even after the sender deletes the message. */
		text: text('text').notNull().default(''),
		reaction: boolean('reaction').notNull().default(false),
		reactions: jsonb('reactions').$type<string[]>().notNull().default([]),
		/** The reactions that are yours. */
		myReactions: jsonb('my_reactions').$type<string[]>().notNull().default([]),
		/** The message this answers. */
		replyToId: text('reply_to_id'),
		edited: boolean('edited').notNull().default(false),
		deleted: boolean('deleted').notNull().default(false),
		/** How far a message you sent got, if the network says. Only ever moves forward. */
		receipt: text('receipt').$type<Receipt>(),
		attachments: jsonb('attachments').$type<StoredAttachment[]>().notNull().default([]),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.conversationId, t.id] }),
		index('message_recent').on(t.ownerId, t.conversationId, t.at, t.id)
	]
);

/**
 * How far ingest has got, one row per conversation. The row with an empty conversation id
 * is the last run as a whole.
 */
export const ingestState = pgTable(
	'ingest_state',
	{
		ownerId: userId('owner_id'),
		conversationId: text('conversation_id').notNull(),
		/** What the chat list said last time, so an unchanged chat is skipped. */
		fingerprint: text('fingerprint'),
		newestAt: at('newest_at'),
		oldestCursor: text('oldest_cursor'),
		/** Nothing older than this is stored by the first backfill. */
		backfillTo: at('backfill_to'),
		/** 'more' to fetch; 'start' when Beeper has no older ones yet; 'done'. */
		backfill: text('backfill').$type<'more' | 'start' | 'done'>(),
		backfillCheckedAt: at('backfill_checked_at'),
		lastSuccessAt: at('last_success_at'),
		lastError: text('last_error'),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.conversationId] })]
);

/** Messages you asked to send, written down before Beeper hears of them. */
export const outbox = pgTable(
	'outbox',
	{
		ownerId: userId('owner_id'),
		/** Made by the screen, so one tap arriving twice sends once. */
		id: text('id').notNull(),
		conversationId: text('conversation_id').notNull(),
		text: text('text').notNull(),
		/** Set when a file goes with it. The bytes are in `outbox_file`. */
		file: jsonb('file').$type<Outgoing['file']>(),
		/** 'unknown' may or may not have gone, so it is never sent again by itself. */
		state: text('state')
			.$type<'scheduled' | 'held' | 'cancelled' | 'sending' | 'sent' | 'failed' | 'unknown'>()
			.notNull(),
		/** Scheduled ones: the time you picked, and the one near it that it goes at. */
		wantedAt: at('wanted_at'),
		sendAt: at('send_at'),
		/** When they had last written, as you approved it. Anything newer holds it. */
		theirAt: at('their_at'),
		/** When Beeper was last asked to take it. */
		handedAt: at('handed_at'),
		/** What Beeper called the chat and the message when it took it. */
		chatId: text('chat_id'),
		pendingId: text('pending_id'),
		/** The message this one answers, on channels that can quote. */
		replyToId: text('reply_to_id'),
		/** The lasting message id, once sent. */
		messageId: text('message_id'),
		/** Our own words, safe to show. */
		problem: text('problem'),
		/** Taken off the screen by you. */
		cleared: boolean('cleared').notNull().default(false),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		index('outbox_conversation').on(t.ownerId, t.conversationId)
	]
);

/**
 * A chat you asked to start, written down before the source hears of it. Neither source can be
 * asked twice without making a second one, so one that may have been made is never tried again.
 */
export const chatStart = pgTable(
	'chat_start',
	{
		ownerId: userId('owner_id'),
		/** Made by the screen. The first message goes into the outbox under the same id. */
		id: text('id').notNull(),
		state: text('state').$type<'creating' | 'created' | 'failed' | 'unknown'>().notNull(),
		/** What the source calls the chat, once made. */
		chatId: text('chat_id'),
		accountId: text('account_id').notNull(),
		/** Our own words, safe to show. */
		problem: text('problem'),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

/** A file you are sending, kept here until it has gone: Beeper only holds uploads briefly. */
export const outboxFile = pgTable(
	'outbox_file',
	{
		ownerId: userId('owner_id'),
		/** The same as the message it goes with. */
		id: text('id').notNull(),
		name: text('name').notNull(),
		mimeType: text('mime_type').notNull(),
		data: bytes('data').notNull(),
		createdAt: at('created_at').notNull().defaultNow()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

// AUTH: agents that may call the app, their tokens, and what was done. Counts and names only.
export const agent = pgTable(
	'agent',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		name: text('name').notNull(),
		/** Off keeps the agent and its tokens but refuses every call. */
		enabled: boolean('enabled').notNull().default(true),
		/** Scopes it holds (`Scope` in access.ts), checked on the server per tool. */
		scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

export const agentToken = pgTable(
	'agent_token',
	{
		/** Unique across all owners: this is what a bearer token is looked up by. */
		hash: text('hash').primaryKey(),
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		agentId: text('agent_id').notNull(),
		/** The first characters, so the screen can tell tokens apart. Not enough to use it. */
		prefix: text('prefix').notNull(),
		createdAt: at('created_at').notNull().defaultNow(),
		expiresAt: at('expires_at'),
		lastUsedAt: at('last_used_at'),
		revokedAt: at('revoked_at')
	},
	(t) => [index('agent_token_agent').on(t.ownerId, t.agentId)]
);

// OAUTH: connectors such as claude.ai sign in as one of the owner's agents, without a pasted token.
// Codes and tokens are stored as hashes only.
export const oauthClient = pgTable('oauth_client', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
	createdAt: at('created_at').notNull().defaultNow()
});

/** One approval by the owner: this client acts as this agent, with these scopes (a snapshot). */
export const oauthGrant = pgTable(
	'oauth_grant',
	{
		id: text('id').primaryKey(),
		ownerId: userId('owner_id'),
		agentId: text('agent_id').notNull(),
		clientId: text('client_id').notNull(),
		scopes: jsonb('scopes').$type<string[]>().notNull(),
		createdAt: at('created_at').notNull().defaultNow(),
		lastUsedAt: at('last_used_at'),
		revokedAt: at('revoked_at')
	},
	(t) => [index('oauth_grant_agent').on(t.ownerId, t.agentId)]
);

export const oauthCode = pgTable('oauth_code', {
	hash: text('hash').primaryKey(),
	grantId: text('grant_id').notNull(),
	clientId: text('client_id').notNull(),
	redirectUri: text('redirect_uri').notNull(),
	challenge: text('challenge').notNull(),
	expiresAt: at('expires_at').notNull()
});

export const oauthToken = pgTable(
	'oauth_token',
	{
		hash: text('hash').primaryKey(),
		grantId: text('grant_id').notNull(),
		kind: text('kind').$type<'access' | 'refresh'>().notNull(),
		expiresAt: at('expires_at').notNull(),
		/** A refresh token is used once. Using it again means it leaked: the grant ends. */
		usedAt: at('used_at')
	},
	(t) => [index('oauth_token_grant').on(t.grantId)]
);

export const auditEvent = pgTable(
	'audit_event',
	{
		id: text('id').primaryKey(),
		ownerId: text('owner_id').notNull(),
		at: at('at').notNull().defaultNow(),
		/** `user` or `agent`, and its id. */
		whoKind: text('who_kind').notNull(),
		whoId: text('who_id').notNull(),
		action: text('action').notNull(),
		target: text('target'),
		result: text('result').notNull(),
		/** Counts, flags, and names of agents and settings. Never message text. */
		detail: jsonb('detail').$type<Record<string, number | boolean | string>>()
	},
	(t) => [index('audit_event_owner_at').on(t.ownerId, t.at)]
);

// CHANNELS: which channels are switched off. A channel with no row is on.
/** One row per channel the user has switched off or on. Written by the server only. */
export const channelSetting = pgTable(
	'channel_setting',
	{
		ownerId: userId('owner_id'),
		channel: text('channel').notNull(),
		enabled: boolean('enabled').notNull().default(true),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.channel] })]
);

// TIERS: the owner's relationship tiers (`tiers.ts`). No row means the built-in ones.
export const tierSetting = pgTable('tier_setting', {
	ownerId: userId('owner_id').primaryKey(),
	data: jsonb('data').notNull(),
	...stamps()
});

// BEEPER SETUP: encrypted access token stored from Settings, sending switch, and known accounts.
export type StoredBeeperAccount = {
	accountId: string;
	network: string;
	channel: string;
	status?: string;
};

export const beeperConnection = pgTable('beeper_connection', {
	ownerId: userId('owner_id').primaryKey(),
	/** Encrypted with `keys.ts` (`purpose: 'beeper-token'`). Never logged or returned. */
	accessToken: text('access_token').notNull(),
	/** Explicit UI switch for sending when using the DB token. Starts off. */
	sendEnabled: boolean('send_enabled').notNull().default(false),
	/** Last known accounts from GET /v1/accounts (sanitized: network, channel, status only). */
	accounts: jsonb('accounts').$type<StoredBeeperAccount[]>().notNull().default([]),
	...stamps()
});

// MESSAGE SOURCE: which of Beeper and Matrix the owner chose. No row means whichever is connected.
export const messageSource = pgTable('message_source', {
	ownerId: userId('owner_id').primaryKey(),
	source: text('source').$type<'beeper' | 'matrix'>().notNull(),
	...stamps()
});

// MATRIX: a server connected from Settings, and the sending switch (also for one named in the
// environment, which keeps no token here).
export const matrixConnection = pgTable('matrix_connection', {
	ownerId: userId('owner_id').primaryKey(),
	/** Address and token, encrypted with `keys.ts` (`purpose: 'matrix-token'`). */
	sealed: text('sealed'),
	/** The server sending was switched on for. Null is off. */
	sendFor: text('send_for'),
	...stamps()
});

// FIRST-RUN OWNER CLAIM: pins ownership to a provider account id (`sub`) when the provider
// reports an unverified email on first sign-in and the owner confirms it.
export const ownerClaim = pgTable('owner_claim', {
	/** Singleton row ('owner') so only one account can ever claim ownership. */
	id: text('id').primaryKey(),
	providerId: text('provider_id').notNull(),
	sub: text('sub').notNull(),
	email: text('email').notNull(),
	claimedAt: at('claimed_at').notNull().defaultNow()
});

/** Short-lived single-use claim waiting for owner confirmation, keyed by SHA-256 of its cookie. */
export const pendingOwnerClaim = pgTable('pending_owner_claim', {
	tokenHash: text('token_hash').primaryKey(),
	providerId: text('provider_id').notNull(),
	sub: text('sub').notNull(),
	email: text('email').notNull(),
	name: text('name').notNull().default(''),
	expiresAt: at('expires_at').notNull(),
	createdAt: at('created_at').notNull().defaultNow()
});

// LOCAL AGENTS & MODEL PROVIDERS: reusable OpenAI-compatible and /v1/systemone endpoints.

export type LocalAgentContextConfig = {
	includeProfile: boolean;
	includeNotes: boolean;
	notesLimit: number;
	includeMessages: boolean;
	messagesLimit: number;
	includeTasks: boolean;
	includeHistoryStats: boolean;
};

export type LocalAgentOutputField = {
	name: string;
	type: 'string' | 'number' | 'boolean' | 'enum';
	description?: string;
	values?: string[];
	required?: boolean;
};

export type DecisionQuestionDef =
	| { type: 'noul'; instructions: string }
	| { type: 'choice'; instructions: string; criteria: Record<string, string> };

export const modelProvider = pgTable(
	'model_provider',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		name: text('name').notNull(),
		/** 'openai-chat' calls /v1/chat/completions; 'systemone-decision' calls /v1/systemone. */
		kind: text('kind').$type<'openai-chat' | 'systemone-decision'>().notNull(),
		baseUrl: text('base_url').notNull(),
		/** Encrypted with `keys.ts` (`purpose: 'agent-provider-key'`). Never returned to screens. */
		apiKey: text('api_key'),
		/** Masked hint (e.g. last 4 characters) for display only. */
		keyHint: text('key_hint'),
		defaultModel: text('default_model').notNull().default(''),
		/** Must be explicitly enabled before non-home endpoints may receive message text or notes. */
		allowExternalPrivateData: boolean('allow_external_private_data').notNull().default(false),
		enabled: boolean('enabled').notNull().default(true),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

export type PromptVersion = {
	systemPrompt: string;
	userPromptTemplate: string;
	/** Who wrote this version: '' is the owner, otherwise an MCP agent's name. */
	by: string;
	/** When it was replaced, as an ISO time. */
	at: string;
};

export const localAgent = pgTable(
	'local_agent',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		/** Stable identifier referenced from YAML automation steps (`agent: <slug>`). */
		slug: text('slug').notNull(),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		kind: text('kind').$type<'prompt' | 'decision'>().notNull(),
		enabled: boolean('enabled').notNull().default(true),
		providerId: text('provider_id').notNull(),
		/** Optional model name override; falls back to provider.defaultModel. */
		model: text('model'),
		/** Scopes controlling what personal data may be augmented into this agent's context. */
		scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
		contextConfig: jsonb('context_config').$type<LocalAgentContextConfig>().notNull(),
		systemPrompt: text('system_prompt').notNull().default(''),
		userPromptTemplate: text('user_prompt_template').notNull().default(''),
		outputMode: text('output_mode').$type<'text' | 'json'>().notNull().default('text'),
		outputSchema: jsonb('output_schema').$type<LocalAgentOutputField[]>(),
		/** For decision agents: preset name or explicit question definitions. */
		decisionPreset: text('decision_preset'),
		decisionQuestions: jsonb('decision_questions').$type<Record<string, DecisionQuestionDef>>(),
		/** Stored in tenths (e.g. 2 => 0.2) to avoid float precision surprises across drivers. */
		temperatureTenths: integer('temperature_tenths'),
		maxTokens: integer('max_tokens'),
		/** Who wrote the prompts in use: '' is the owner, otherwise an MCP agent's name. */
		promptBy: text('prompt_by').notNull().default(''),
		/** Earlier prompts, newest first, so the owner can put one back. */
		promptHistory: jsonb('prompt_history').$type<PromptVersion[]>().notNull().default([]),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		uniqueIndex('local_agent_owner_slug').on(t.ownerId, t.slug)
	]
);

// AUTOMATIONS: declarative YAML rules, bounded run traces, and persisted suggested reply drafts.

export type AutomationStepTrace = {
	index: number;
	id?: string;
	action: string;
	status: 'ok' | 'skipped' | 'stopped' | 'error';
	durationMs: number;
	/** Safe summary (counts/flags/labels only — never raw message bodies). */
	summary?: string;
	error?: string;
	/** The condition this step ran, or was skipped, on. */
	condition?: string;
	outcomes?: RunOutcome[];
	agent?: { name: string; model: string };
	scores?: DecisionScore[];
	/** A model's answer, bounded (`keptOutput`). It may repeat message text. */
	output?: Record<string, unknown>;
	/** The messages the agent was given, oldest first. Ids only. */
	read?: { from: string; to: string; messages: MessageRef[] };
};

export const automationRule = pgTable(
	'automation_rule',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		name: text('name').notNull(),
		enabled: boolean('enabled').notNull().default(false),
		/** Authoritative YAML source, preserving user comments and formatting. */
		yaml: text('yaml').notNull(),
		/** Comma-joined trigger kinds for quick filtering (e.g. 'message.received'). */
		triggerKinds: jsonb('trigger_kinds').$type<string[]>().notNull().default([]),
		sortOrder: integer('sort_order').notNull().default(0),
		lastRunAt: at('last_run_at'),
		lastStatus: text('last_status').$type<'ok' | 'skipped' | 'error' | 'capped'>(),
		lastError: text('last_error'),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

export const automationRun = pgTable(
	'automation_run',
	{
		id: text('id').primaryKey(),
		ownerId: userId('owner_id'),
		ruleId: text('rule_id').notNull(),
		triggerKind: text('trigger_kind').notNull(),
		targetKind: text('target_kind').$type<'person' | 'conversation' | 'task' | 'sweep'>().notNull(),
		targetId: text('target_id'),
		targetLabel: text('target_label'),
		/** Why this target was picked. */
		reason: text('reason'),
		status: text('status').$type<'ok' | 'skipped' | 'error' | 'capped'>().notNull(),
		dryRun: boolean('dry_run').notNull().default(false),
		stepsTrace: jsonb('steps_trace').$type<AutomationStepTrace[]>().notNull().default([]),
		error: text('error'),
		startedAt: at('started_at').notNull().defaultNow(),
		finishedAt: at('finished_at')
	},
	(t) => [
		index('automation_run_owner_rule').on(t.ownerId, t.ruleId, t.startedAt),
		index('automation_run_started').on(t.startedAt)
	]
);

/**
 * A `message.received` rule with `settle`, waiting to run for one chat. Kept here so a restart
 * does not lose it. Ids and times only.
 */
export const automationPending = pgTable(
	'automation_pending',
	{
		ownerId: userId('owner_id'),
		ruleId: text('rule_id').notNull(),
		conversationId: text('conversation_id').notNull(),
		/** Their first unanswered message this run will cover, for `maxWait`. */
		firstAt: at('first_at').notNull(),
		/** Their newest, which the run is about. */
		latestAt: at('latest_at').notNull(),
		message: jsonb('message')
			.$type<{ id: string; channel: string; hasAttachments: boolean }>()
			.notNull(),
		dueAt: at('due_at').notNull(),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.ruleId, t.conversationId] }),
		index('automation_pending_due').on(t.dueAt)
	]
);

/**
 * Suggested reply drafts written by automations or local agents.
 * Waiting drafts show in the chat for explicit human review ("Edit in box" or "Dismiss") —
 * never auto-sent. Newer incoming messages or user sends automatically expire pending drafts.
 */
export const draft = pgTable(
	'draft',
	{
		ownerId: userId('owner_id'),
		id: text('id').notNull(),
		conversationId: text('conversation_id').notNull(),
		personId: text('person_id'),
		text: text('text').notNull(),
		why: text('why').notNull().default(''),
		by: text('by').notNull(),
		ruleId: text('rule_id'),
		/** The rule run that saved it. */
		origin: jsonb('origin').$type<Origin>(),
		dedupeKey: text('dedupe_key'),
		basedOnMessageAt: at('based_on_message_at'),
		status: text('status')
			.$type<'pending' | 'dismissed' | 'used' | 'expired'>()
			.notNull()
			.default('pending'),
		...stamps()
	},
	(t) => [
		primaryKey({ columns: [t.ownerId, t.id] }),
		index('draft_owner_conversation').on(t.ownerId, t.conversationId, t.status)
	]
);

// GENERAL: the settings in `general.ts`. Only what the owner chose; written by the server only.
export const generalSetting = pgTable('general_setting', {
	ownerId: userId('owner_id').primaryKey(),
	data: jsonb('data').notNull(),
	...stamps()
});

// NOTIFY: Web Push. Written by the server only (`server/push.ts`).

/** This server's VAPID key pair. */
export const pushKey = pgTable('push_key', {
	ownerId: userId('owner_id').primaryKey(),
	publicKey: text('public_key').notNull(),
	/** Encrypted with `keys.ts` (`purpose: 'push'`). */
	privateKey: text('private_key').notNull(),
	createdAt: at('created_at').notNull().defaultNow()
});

/** One per browser or app that asked to be notified. */
export const pushSubscription = pgTable(
	'push_subscription',
	{
		ownerId: userId('owner_id'),
		/** A hash of the push address. */
		id: text('id').notNull(),
		/** The address and the device's keys, encrypted with `keys.ts`. */
		target: text('target').notNull(),
		/** The push service's host name, to tell devices apart. */
		service: text('service').notNull(),
		name: text('name').notNull().default(''),
		/** This device's alert choices. */
		prefs: jsonb('prefs').$type<DevicePrefs>().notNull(),
		lastSentAt: at('last_sent_at'),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.id] })]
);

/** The newest message of each chat already dealt with, so none notifies twice. */
export const pushSent = pgTable(
	'push_sent',
	{
		ownerId: userId('owner_id'),
		conversationId: text('conversation_id').notNull(),
		messageAt: at('message_at').notNull()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.conversationId] })]
);

/**
 * What each device has already been reminded of (`server/reminders.ts`). Kept per device, since
 * one in quiet hours is told later than another.
 */
export const pushReminded = pgTable(
	'push_reminded',
	{
		ownerId: userId('owner_id'),
		deviceId: text('device_id').notNull(),
		/** What it was about, such as `held:<id>`. */
		key: text('key').notNull(),
		/** When that came up. A later time for the same thing is told again. */
		at: at('at').notNull()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.deviceId, t.key] })]
);

// CONTACTS: every address book beside Google's own tables. Written only by the server.

/** Which person here is which contact in an address book. */
export const contactSyncLink = pgTable(
	'contact_sync_link',
	{
		ownerId: userId('owner_id'),
		provider: text('provider').$type<'google' | 'carddav' | 'vcard'>().notNull(),
		/** The provider's own name for the contact. */
		externalId: text('external_id').notNull(),
		personId: text('person_id').notNull(),
		/** What both sides agreed on after the last sync. */
		base: jsonb('base'),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.provider, t.externalId] })]
);

export const carddavConnection = pgTable('carddav_connection', {
	ownerId: userId('owner_id').primaryKey(),
	/** As typed, and the address book found there. */
	url: text('url').notNull(),
	bookUrl: text('book_url').notNull(),
	username: text('username').notNull(),
	/** Encrypted. */
	password: text('password').notNull(),
	/** False until the first-run preview has been accepted. */
	enabled: boolean('enabled').notNull().default(false),
	decisions: jsonb('decisions').$type<Record<string, string>>().notNull().default({}),
	report: jsonb('report'),
	lastRunAt: at('last_run_at'),
	lastError: text('last_error'),
	...stamps()
});

/** Each card as the server last held it, so only changed ones are read again. */
export const carddavContact = pgTable(
	'carddav_contact',
	{
		ownerId: userId('owner_id'),
		href: text('href').notNull(),
		etag: text('etag').notNull(),
		card: text('card').notNull(),
		deleted: boolean('deleted').notNull().default(false),
		...stamps()
	},
	(t) => [primaryKey({ columns: [t.ownerId, t.href] })]
);

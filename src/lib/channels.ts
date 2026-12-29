/**
 * Dynamic channels built from Beeper Server's accounts, backed by a small table of known
 * networks and their capabilities plus a safe generic fallback for unknown networks.
 */
import type { Channel } from './types.ts';

export type ChannelCapabilities = {
	receipts: boolean;
	replies: boolean;
	reactions: boolean;
	/** Takes a recording as a voice message. On only once seen to work on a real chat. */
	voiceNotes: boolean;
};

export type NetworkSpec = {
	/** Canonical channel name shown in Yapiba. */
	channel: Channel;
	/** Lowercased Beeper `network` values that map to this channel. */
	aliases: readonly string[];
	/** Lowercased Beeper `bridge.type` values that map to this channel. */
	bridgeTypes?: readonly string[];
	capabilities: ChannelCapabilities;
};

/** Safe generic fallback for any network not listed in `KNOWN_NETWORKS`. */
export const DEFAULT_CAPABILITIES: ChannelCapabilities = {
	receipts: false,
	replies: false,
	reactions: false,
	voiceNotes: false
};

/** Small table of known networks and what each supports. */
export const KNOWN_NETWORKS: readonly NetworkSpec[] = [
	{
		channel: 'WhatsApp',
		aliases: ['whatsapp'],
		bridgeTypes: ['whatsapp'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Instagram',
		aliases: ['instagram'],
		bridgeTypes: ['instagram'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Messenger',
		aliases: ['messenger', 'facebook', 'facebook messenger'],
		bridgeTypes: ['facebook', 'meta'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Telegram',
		aliases: ['telegram'],
		bridgeTypes: ['telegram'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Signal',
		aliases: ['signal'],
		bridgeTypes: ['signal'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		// Beeper Cloud only (announced 2026-06). Nothing about replies, reactions or receipts is
		// documented, so all three stay off until `beeper-channels-probe` or a real chat shows them.
		channel: 'Line',
		aliases: ['line', 'line messenger'],
		bridgeTypes: ['line'],
		capabilities: { receipts: false, replies: false, reactions: false, voiceNotes: false }
	},
	{
		channel: 'Google Voice',
		aliases: ['google voice'],
		bridgeTypes: ['googlevoice', 'gvoice'],
		capabilities: { receipts: false, replies: false, reactions: false, voiceNotes: false }
	},
	{
		channel: 'SMS',
		aliases: ['sms', 'android sms'],
		bridgeTypes: ['sms', 'androidsms'],
		capabilities: { receipts: false, replies: false, reactions: false, voiceNotes: false }
	},
	{
		channel: 'iMessage',
		aliases: ['imessage'],
		bridgeTypes: ['imessage', 'imessagego'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Google Messages',
		aliases: ['google messages'],
		bridgeTypes: ['gmessages'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Google Chat',
		aliases: ['google chat'],
		bridgeTypes: ['gchat'],
		capabilities: { receipts: false, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Slack',
		aliases: ['slack'],
		bridgeTypes: ['slack'],
		capabilities: { receipts: false, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Discord',
		aliases: ['discord'],
		bridgeTypes: ['discord'],
		capabilities: { receipts: false, replies: true, reactions: true, voiceNotes: false }
	},
	{
		// Capabilities here are guesses, not read from Beeper.
		// Some chats are read-only (sent InMail nobody answered, sponsored InMail); Beeper refuses a
		// reply there and the outbox records that as a failed send.
		channel: 'LinkedIn',
		aliases: ['linkedin'],
		bridgeTypes: ['linkedin'],
		capabilities: { receipts: true, replies: false, reactions: true, voiceNotes: false }
	},
	{
		channel: 'X',
		aliases: ['x', 'twitter'],
		bridgeTypes: ['twitter', 'x'],
		capabilities: { receipts: true, replies: true, reactions: true, voiceNotes: false }
	},
	{
		channel: 'Email',
		aliases: ['email'],
		bridgeTypes: ['email'],
		capabilities: { receipts: false, replies: false, reactions: false, voiceNotes: false }
	}
];

/** Canonical names of known networks (used as suggestions when adding a manual handle). */
export const KNOWN_CHANNELS: readonly Channel[] = KNOWN_NETWORKS.map((n) => n.channel);

/** Beeper's own built-in Matrix/help account is not a messaging channel we ingest. */
const IGNORED_NETWORKS = new Set(['beeper', 'hungryserv']);

const BY_ALIAS = new Map<string, NetworkSpec>();
const BY_BRIDGE = new Map<string, NetworkSpec>();
for (const spec of KNOWN_NETWORKS) {
	BY_ALIAS.set(spec.channel.toLowerCase(), spec);
	for (const alias of spec.aliases) BY_ALIAS.set(alias.toLowerCase(), spec);
	for (const bridge of spec.bridgeTypes ?? []) BY_BRIDGE.set(bridge.toLowerCase(), spec);
}

/** Strips control characters and caps length for an arbitrary network label from the server. */
export function sanitiseChannelName(raw: string | undefined): Channel | undefined {
	if (!raw) return undefined;
	// eslint-disable-next-line no-control-regex
	const cleaned = raw
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.trim()
		.slice(0, 80);
	return cleaned || undefined;
}

export function isValidChannelName(name: string): boolean {
	const cleaned = sanitiseChannelName(name);
	return !!cleaned && cleaned === name.trim();
}

export type AccountLike = {
	network?: string;
	bridge?: { type?: string; provider?: string };
};

/**
 * Resolves a Beeper account to its Yapiba channel name.
 * Known networks use their canonical name; unknown networks safely fall back to the server's
 * network or bridge label. Beeper's own internal account returns undefined.
 */
export function channelForAccount(account: AccountLike): Channel | undefined {
	const netKey = account.network?.trim().toLowerCase() ?? '';
	const bridgeKey = account.bridge?.type?.trim().toLowerCase() ?? '';
	if (IGNORED_NETWORKS.has(netKey) || IGNORED_NETWORKS.has(bridgeKey)) return undefined;

	const known = BY_ALIAS.get(netKey) ?? BY_BRIDGE.get(bridgeKey);
	if (known) return known.channel;

	return sanitiseChannelName(account.network) ?? sanitiseChannelName(account.bridge?.type);
}

/** Unique channels present in a list of Beeper accounts, in the order they appear. */
export function channelsFromAccounts(accounts: readonly AccountLike[]): Channel[] {
	const seen = new Set<Channel>();
	const result: Channel[] = [];
	for (const account of accounts) {
		const channel = channelForAccount(account);
		if (channel && !seen.has(channel)) {
			seen.add(channel);
			result.push(channel);
		}
	}
	return result;
}

/** Capabilities for a channel, falling back to safe false defaults for unknown networks. */
export function capabilitiesOf(channel: Channel | undefined): ChannelCapabilities {
	if (!channel) return DEFAULT_CAPABILITIES;
	const key = channel.trim().toLowerCase();
	return (
		BY_ALIAS.get(key)?.capabilities ?? BY_BRIDGE.get(key)?.capabilities ?? DEFAULT_CAPABILITIES
	);
}

export const supportsReceipts = (channel: Channel | undefined): boolean =>
	capabilitiesOf(channel).receipts;
export const supportsReplies = (channel: Channel | undefined): boolean =>
	capabilitiesOf(channel).replies;
export const supportsReactions = (channel: Channel | undefined): boolean =>
	capabilitiesOf(channel).reactions;

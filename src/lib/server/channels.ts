/**
 * Which channels Yapiba reads and sends on, and whether each is on. Off means: nothing is
 * read from it, nothing is sent on it, and a message scheduled for it is held for you. What is
 * already stored stays, and still shows (marked paused). Beeper itself is not touched, so
 * turning it on again simply catches up. A channel with no row is on.
 *
 * Channels are built dynamically from the server's Beeper accounts (cached in `beeper_connection`
 * and seen in stored `conversation` / `channel_setting` rows). This file never imports
 * `server/beeper/` so MCP tools and automations can read channel states cleanly.
 */
import { and, eq } from 'drizzle-orm';
import { capabilitiesOf, isValidChannelName } from '../channels.ts';
import type { Channel } from '../types.ts';
import type { Db } from './db/index.ts';
import { beeperConnection, channelSetting, conversation } from './db/schema.ts';

/** The channels that are switched off. */
export async function pausedChannels(db: Db, ownerId: string): Promise<Set<Channel>> {
	const rows = await db
		.select({ channel: channelSetting.channel })
		.from(channelSetting)
		.where(and(eq(channelSetting.ownerId, ownerId), eq(channelSetting.enabled, false)));
	return new Set(rows.map((r) => r.channel as Channel));
}

/** Any channel with no off row is on. */
export async function channelOn(db: Db, ownerId: string, channel: string) {
	return !(await pausedChannels(db, ownerId)).has(channel);
}

/**
 * Distinct channels known for this owner: from connected Beeper accounts first, then any
 * channel with stored conversations or an explicit on/off setting.
 */
export async function knownChannels(db: Db, ownerId: string): Promise<Channel[]> {
	const seen = new Set<Channel>();
	const result: Channel[] = [];
	const add = (channel: string | undefined) => {
		if (!channel || seen.has(channel)) return;
		seen.add(channel);
		result.push(channel);
	};

	const [conn] = await db
		.select({ accounts: beeperConnection.accounts })
		.from(beeperConnection)
		.where(eq(beeperConnection.ownerId, ownerId));
	for (const a of conn?.accounts ?? []) add(a.channel);

	const convs = await db
		.selectDistinct({ channel: conversation.channel })
		.from(conversation)
		.where(eq(conversation.ownerId, ownerId));
	for (const c of convs) add(c.channel);

	const settings = await db
		.select({ channel: channelSetting.channel })
		.from(channelSetting)
		.where(eq(channelSetting.ownerId, ownerId));
	for (const s of settings) add(s.channel);

	return result;
}

/** Every known channel and whether it is on. The one list the rest of the app reads. */
export async function channelStates(
	db: Db,
	ownerId: string,
	channels?: readonly Channel[]
): Promise<{ channel: Channel; on: boolean }[]> {
	const paused = await pausedChannels(db, ownerId);
	const list = channels ? [...new Set([...channels, ...paused])] : await knownChannels(db, ownerId);
	return list.map((channel) => ({ channel, on: !paused.has(channel) }));
}

export async function setChannel(
	db: Db,
	ownerId: string,
	channel: Channel,
	enabled: boolean,
	now = new Date()
) {
	if (!isValidChannelName(channel)) throw new Error('Invalid channel name.');
	const clean = channel.trim();
	await db
		.insert(channelSetting)
		.values({ ownerId, channel: clean, enabled, createdAt: now, updatedAt: now })
		.onConflictDoUpdate({
			target: [channelSetting.ownerId, channelSetting.channel],
			set: { enabled, updatedAt: now }
		});
}

/**
 * Whether a voice message may go on this channel. `YAP_VOICE_NOTES` names channels to try it on,
 * comma between them, before the table in `channels.ts` says they work.
 */
export function voiceNotesOn(
	channel: string,
	env: Record<string, string | undefined> = process.env
) {
	const tried = (env.YAP_VOICE_NOTES ?? '').split(',').map((c) => c.trim().toLowerCase());
	return capabilitiesOf(channel).voiceNotes || tried.includes(channel.trim().toLowerCase());
}

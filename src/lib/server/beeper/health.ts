/**
 * How the channels are doing, for the Settings screen and a quiet notice elsewhere. Reads only
 * (the account list), in our own words: nothing Beeper says is passed on, so no message text
 * and no account names can reach the screen.
 */
import { and, eq, sql } from 'drizzle-orm';
import { channelForAccount } from '../../channels.ts';
import type { AccountHealth, BackendHealth, MessageReader } from '../backend/index.ts';
import type { Channel } from '../../types.ts';
import { knownChannels, pausedChannels } from '../channels.ts';
import type { Db } from '../db/index.ts';
import { beeperConnection, ingestState, type StoredBeeperAccount } from '../db/schema.ts';
import { BeeperError, type BeeperAccount, type BeeperApi } from './api.ts';

/** `working` is a connection still catching up; `attention` is one that needs you in Beeper. */
export type ChannelHealth = {
	channel: Channel;
	state: 'ok' | 'working' | 'attention' | 'missing' | 'paused' | 'unknown';
	text: string;
};

export type { AccountHealth };

export type Health = {
	beeper: {
		state: 'ok' | 'off' | 'token' | 'down' | 'trouble';
		text: string;
	};
	channels: ChannelHealth[];
	accounts: AccountHealth[];
	/** When messages were last read in full, if ever. */
	lastReadAt?: Date;
};

const WORKING = new Set(['connecting', 'backfilling', 'reconnecting', 'syncing']);
const ORDER = { ok: 0, working: 1, attention: 2 } as const;

/** Beeper's word for one account's state, as one of ours. Unknown words need attention. */
export function accountState(status: string | undefined): keyof typeof ORDER {
	const word = (status ?? '').toLowerCase();
	if (word === 'connected') return 'ok';
	return WORKING.has(word) ? 'working' : 'attention';
}

const WORDS = {
	ok: 'Connected.',
	working: 'Catching up. This can take a while.',
	attention: 'Beeper needs you to sign in to this one again. Open Beeper and reconnect it.',
	missing: 'Not connected in Beeper.',
	paused: 'Paused. Nothing is read or sent here.'
} as const;

/** Sanitises Beeper's `/v1/accounts` reply into safe network/channel/status summaries. */
export function summariseAccounts(accounts: BeeperAccount[]): {
	stored: StoredBeeperAccount[];
	shown: AccountHealth[];
} {
	const stored: StoredBeeperAccount[] = [];
	const shown: AccountHealth[] = [];
	for (const account of accounts) {
		const channel = channelForAccount(account);
		if (!channel) continue;
		const network = account.network?.trim() || account.bridge?.type?.trim() || channel;
		const state = accountState(account.status);
		stored.push({
			accountId: account.accountID,
			network,
			channel,
			...(account.status && { status: account.status })
		});
		shown.push({
			accountId: account.accountID,
			network,
			channel,
			state,
			text: WORDS[state]
		});
	}
	return { stored, shown };
}

const asked = (error: unknown): BackendHealth => {
	const reason = error instanceof BeeperError ? error.reason : undefined;
	if (reason === 'token') {
		return {
			state: 'token',
			text: 'Beeper needs you to sign in again. Yapiba’s access to it has stopped working.',
			accounts: []
		};
	}
	if (reason === 'down') {
		return {
			state: 'down',
			text: 'Beeper is not answering. Is it open, with its API on? Messages will catch up.',
			accounts: []
		};
	}
	return { state: 'trouble', text: 'Beeper gave an answer that could not be used.', accounts: [] };
};

/** Asks Beeper for its accounts and says how it went. */
export async function beeperHealth(api: BeeperApi): Promise<BackendHealth> {
	let accounts: BeeperAccount[];
	try {
		accounts = await api.accounts();
	} catch (error) {
		return asked(error);
	}
	const { stored, shown } = summariseAccounts(accounts);
	return {
		state: 'ok',
		text: 'Beeper is answering.',
		accounts: shown.map((a, i) => ({ ...a, status: stored[i].status }))
	};
}

/** The notice the whole app shows when messages are not coming in, or none. */
export async function readProblem(db: Db, ownerId: string) {
	const [row] = await db
		.select({ lastError: ingestState.lastError, lastSuccessAt: ingestState.lastSuccessAt })
		.from(ingestState)
		.where(and(eq(ingestState.ownerId, ownerId), eq(ingestState.conversationId, '')));
	return { problem: row?.lastError ?? undefined, lastReadAt: row?.lastSuccessAt ?? undefined };
}

/** `reader` is undefined when nothing is connected, or there is only practice data. */
export async function health(
	db: Db,
	ownerId: string,
	reader: MessageReader | undefined
): Promise<Health> {
	const { lastReadAt } = await readProblem(db, ownerId);
	const paused = await pausedChannels(db, ownerId);
	const rows = (
		state: 'missing' | 'ok' | 'working' | 'attention',
		channel: Channel,
		text: string = WORDS[state]
	) =>
		paused.has(channel)
			? ({ channel, state: 'paused', text: WORDS.paused } as const)
			: ({ channel, state, text } as const);

	/** Beeper cannot say how each one is, so only what is known here is shown. */
	const unknown = async (beeper: Health['beeper']): Promise<Health> => {
		const known = await knownChannels(db, ownerId);
		return {
			beeper,
			channels: known.map((channel) =>
				paused.has(channel)
					? rows('missing', channel)
					: ({ channel, state: 'unknown', text: '' } as const)
			),
			accounts: [],
			lastReadAt
		};
	};

	if (!reader) {
		return unknown({
			state: 'off',
			text: 'Yapiba is not reading Beeper here. No token is set, or this is practice data.'
		});
	}
	const found = await reader.health();
	if (found.state !== 'ok') return unknown({ state: found.state, text: found.text });

	// Beeper's own word for each state is cached, and never reaches a screen.
	const shown = found.accounts.map(({ status: _, ...account }) => account);
	// Cache the discovered accounts on any existing DB connection row so MCP/Settings see them.
	if (reader.id === 'beeper') {
		await db
			.update(beeperConnection)
			.set({
				accounts: found.accounts.map(({ accountId, network, channel, status }) => ({
					accountId,
					network,
					channel,
					...(status && { status })
				})),
				updatedAt: sql`now()`
			})
			.where(eq(beeperConnection.ownerId, ownerId));
	}

	// A channel reads as its worst account, in the words of whoever holds it.
	const worst = new Map<Channel, (typeof shown)[number]>();
	for (const a of shown) {
		const had = worst.get(a.channel);
		if (!had || ORDER[a.state] > ORDER[had.state]) worst.set(a.channel, a);
	}
	const discovered = new Set(shown.map((a) => a.channel));
	// Include any paused channel not currently reported by Beeper so the user can still unpause it.
	const allChannels = [...new Set([...discovered, ...paused])];
	return {
		beeper: { state: 'ok', text: found.text },
		channels: allChannels.map((channel) => {
			const account = worst.get(channel);
			if (account) return rows(account.state, channel, account.text);
			return rows('missing', channel, reader.id === 'beeper' ? WORDS.missing : 'Not connected.');
		}),
		accounts: shown,
		lastReadAt
	};
}

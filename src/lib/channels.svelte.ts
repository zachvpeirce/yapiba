/** Which channels are switched off or available, as the screens see it. Filled by the root layout. */
import type { Channel } from './types.ts';

export const channelState = $state({
	paused: [] as Channel[],
	/** Channels known from the server's Beeper accounts and stored conversations. */
	available: [] as Channel[],
	/** Why messages are not coming in, in our own words, when they are not. */
	trouble: undefined as string | undefined
});

export const isPaused = (channel: Channel | undefined) =>
	!!channel && channelState.paused.includes(channel);

export const setPaused = (channels: Channel[], trouble?: string, available?: Channel[]) => {
	channelState.paused = channels;
	channelState.trouble = trouble;
	if (available) channelState.available = available;
};

/** Switches a channel on or off. The screen changes first; it is put back if the server says no. */
export async function switchChannel(channel: Channel, on: boolean) {
	const before = channelState.paused;
	channelState.paused = on
		? before.filter((c) => c !== channel)
		: [...new Set([...before, channel])];
	try {
		const response = await fetch('/api/messages', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ want: 'channel', channel, on })
		});
		if (!response.ok) throw new Error(String(response.status));
		return true;
	} catch {
		channelState.paused = before;
		return false;
	}
}

export type HealthAccount = {
	accountId: string;
	network: string;
	channel: Channel;
	state: 'ok' | 'working' | 'attention';
	text: string;
};

export type Health = {
	beeper: { state: 'ok' | 'off' | 'token' | 'down' | 'trouble'; text: string };
	channels: {
		channel: Channel;
		state: 'ok' | 'working' | 'attention' | 'missing' | 'paused' | 'unknown';
		text: string;
	}[];
	accounts?: HealthAccount[];
	lastReadAt?: Date;
	/** Whether changes are heard as they happen. */
	feed?: { state: 'off' | 'connecting' | 'listening' | 'trouble'; reason?: string };
};

/** How Beeper and each channel are doing, asked fresh. */
export async function askHealth(): Promise<Health> {
	const response = await fetch('/api/messages', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ want: 'health' })
	});
	if (!response.ok) throw new Error(String(response.status));
	const body = await response.json();
	return { ...body, lastReadAt: body.lastReadAt ? new Date(body.lastReadAt) : undefined };
}

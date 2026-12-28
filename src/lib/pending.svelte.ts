import type { VoiceFile } from './voice.ts';

/**
 * What you pressed Send on and Yapiba has not answered for yet. The reply box empties at once, so
 * the words are held here: outside the screen, so leaving it cannot lose a failed one.
 */
export type Pending = {
	/** Sent again with the same id, so it cannot go twice. */
	id: string;
	screen: string;
	to: string;
	words: string;
	file?: VoiceFile;
	replyTo?: string;
	/** Set when scheduling: the time picked. */
	when?: Date;
	at: Date;
	/** Why it did not go. Unset while still on its way. */
	problem?: string;
};

let waiting = $state.raw<Pending[]>([]);

export const pendingOn = (screen: string) => waiting.filter((p) => p.screen === screen);

export function setPending(item: Pending) {
	const known = waiting.some((p) => p.id === item.id);
	waiting = known ? waiting.map((p) => (p.id === item.id ? item : p)) : [...waiting, item];
}

export function dropPending(id: string) {
	waiting = waiting.filter((p) => p.id !== id);
}

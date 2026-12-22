import { defaultTarget } from './people.ts';
import type { Conversation } from './types.ts';

/**
 * Which chat the reply box points at. A chat from a source that is no longer connected (`away`)
 * cannot be sent in, so it gives way to one that can: on the same channel if there is one, else
 * the usual default. With `keep`, set whenever there is a draft, the channel is never changed by
 * itself.
 */
export function replyChat(
	chats: Conversation[],
	picked: string,
	keep = false
): Conversation | undefined {
	const here = chats.filter((c) => !c.away);
	const chosen = chats.find((c) => c.id === picked);
	if (chosen && !chosen.away) return chosen;
	if (chosen) {
		const same = defaultTarget(here.filter((c) => c.channel === chosen.channel));
		if (same) return same;
		if (keep) return chosen;
	}
	// A group is never a default, but one asked for by name is kept above.
	return defaultTarget(here) ?? chosen ?? defaultTarget(chats);
}

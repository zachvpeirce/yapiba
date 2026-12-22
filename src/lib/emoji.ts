// Emoji shortcuts, as in Slack: type ":smi" and pick one. The names are Slack's (the iamcal set,
// from the emojibase-data package). Pure rules only; the data loads on first use (emojiData.ts).

export type Emoji = {
	char: string;
	/** Shortcodes, the first being the one shown. */
	names: string[];
	/** Other words that find it ("happy" finds :smile:). */
	words: string[];
	order: number;
};

type Entry = { hexcode: string; unicode: string; order?: number; tags?: string[]; label: string };

/** Joins the two files of the package: only emoji that have a shortcode can be typed. */
export function buildIndex(
	entries: readonly Entry[],
	shortcodes: Record<string, string | string[]>
): Emoji[] {
	const out: Emoji[] = [];
	for (const entry of entries) {
		const code = shortcodes[entry.hexcode];
		if (!code) continue;
		const names = [code].flat();
		out.push({
			char: entry.unicode,
			names,
			words: [...new Set([...(entry.tags ?? []), ...entry.label.split(' ')])],
			order: entry.order ?? Number.MAX_SAFE_INTEGER
		});
	}
	return out.sort((a, b) => a.order - b.order);
}

/** What was typed so far: where the colon is, and the letters after it. */
export type Trigger = { start: number; query: string };

const NAME = /^[a-z0-9_+-]*$/i;

/**
 * A shortcut is under way when the text just before the caret is a colon, at the start or after
 * a space, and then at least two name characters. Two, so that ":)" and times like 10:30 never
 * open anything (as in Slack).
 */
export function findTrigger(text: string, caret: number): Trigger | undefined {
	const before = text.slice(0, caret);
	const start = before.lastIndexOf(':');
	if (start < 0) return undefined;
	if (start > 0 && !/\s/.test(before[start - 1])) return undefined;
	const query = before.slice(start + 1);
	if (query.length < 2 || !NAME.test(query)) return undefined;
	return { start, query: query.toLowerCase() };
}

/** Best matches first: names that begin with it, then names that contain it, then other words. */
export function search(index: readonly Emoji[], query: string, limit = 8): Emoji[] {
	const q = query.toLowerCase().replace(/^:/, '');
	if (!q) return [];
	const rank = (e: Emoji) => {
		if (e.names.some((n) => n === q)) return 0;
		if (e.names.some((n) => n.startsWith(q))) return 1;
		if (e.names.some((n) => n.includes(q))) return 2;
		if (e.words.some((w) => w.toLowerCase().startsWith(q))) return 3;
		return 4;
	};
	return index
		.map((emoji) => ({ emoji, rank: rank(emoji) }))
		.filter((r) => r.rank < 4)
		.sort((a, b) => a.rank - b.rank || a.emoji.order - b.emoji.order)
		.slice(0, limit)
		.map((r) => r.emoji);
}

export type Edit = { text: string; caret: number };

/** Puts the chosen emoji where the shortcut was, with a space after so typing carries on. */
export function insert(text: string, caret: number, trigger: Trigger, emoji: Emoji): Edit {
	const head = text.slice(0, trigger.start) + emoji.char + ' ';
	return { text: head + text.slice(caret).replace(/^ /, ''), caret: head.length };
}

/**
 * Typing the closing colon of a complete name (":tada:") turns it into the emoji straight away,
 * without opening the list. Called after the colon has been typed.
 */
export function closeShortcode(
	index: readonly Emoji[],
	text: string,
	caret: number
): Edit | undefined {
	if (text[caret - 1] !== ':') return undefined;
	const open = findTrigger(text, caret - 1);
	if (!open) return undefined;
	const emoji = index.find((e) => e.names.includes(open.query));
	if (!emoji) return undefined;
	const head = text.slice(0, open.start) + emoji.char;
	return { text: head + text.slice(caret), caret: head.length };
}

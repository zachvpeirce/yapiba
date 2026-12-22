import { buildIndex, type Emoji } from './emoji.ts';

let loading: Promise<Emoji[]> | undefined;

/** About 600 KB of names, fetched the first time someone types ":" and kept after that. */
export function loadEmoji(): Promise<Emoji[]> {
	loading ??= Promise.all([
		import('emojibase-data/en/compact.json'),
		import('emojibase-data/en/shortcodes/iamcal.json')
	]).then(([compact, codes]) => buildIndex(compact.default, codes.default));
	// A failed fetch (offline) is tried again next time rather than remembered.
	loading.catch(() => (loading = undefined));
	return loading;
}

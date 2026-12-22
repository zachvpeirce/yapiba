/**
 * Finds web addresses (and optionally email addresses) in text. Message text is untrusted,
 * so only `http:`, `https:`, and validated `mailto:` links are ever produced.
 */
export type Piece = {
	text: string;
	href?: string;
	kind?: 'url' | 'email';
	/** Compact readable label for very long URLs; full address stays in `href` and `title`. */
	label?: string;
};

const FOUND = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const FOUND_WITH_EMAIL =
	/(?:\b(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b)/gi;
const TRAILING = /[.,;:!?'"\]}*_]+$/;
const PAIRS: Record<string, string> = { ')': '(', ']': '[' };

/** Punctuation that ends a sentence is not part of the address; a closing bracket is only if opened inside it. */
function trim(url: string): string {
	for (;;) {
		const cut = url.replace(TRAILING, '');
		const last = cut.at(-1);
		const open = last && PAIRS[last];
		if (open && cut.split(last).length > cut.split(open).length) {
			url = cut.slice(0, -1);
			continue;
		}
		return cut;
	}
}

/** Validates a URL string to safe http/https only, allowing bare `www.` or optional bare hostnames. */
export function safeHttpUrl(raw: string, allowBareHost = false): string | undefined {
	const cleaned = raw.trim();
	if (!cleaned) return undefined;
	// Never coerce another explicit scheme (e.g. javascript:, data:, ftp:) into https.
	const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(cleaned);
	const candidate = hasScheme
		? cleaned
		: /^www\./i.test(cleaned) || (allowBareHost && /^[^\s/]+\.[a-z]{2,}(?:\/.*)?$/i.test(cleaned))
			? `https://${cleaned}`
			: undefined;
	if (!candidate) return undefined;
	try {
		const parsed = new URL(candidate);
		if (
			(parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
			parsed.hostname.includes('.')
		) {
			return parsed.href;
		}
	} catch {
		// Not a valid address.
	}
	return undefined;
}

/** Shortens very long URLs for visual scannability while keeping host + start of path clear. */
export function compactUrlLabel(url: string, maxLength = 48): string {
	const stripped = url.replace(/^https?:\/\//i, '').replace(/\/$/, '');
	if (stripped.length <= maxLength) return stripped;
	return `${stripped.slice(0, maxLength - 1)}…`;
}

/** External maps link for a formatted street address. */
export function mapsUrl(address: string): string {
	return `https://maps.google.com/?q=${encodeURIComponent(address.trim())}`;
}

export function linkify(text: string): Piece[] {
	const pieces: Piece[] = [];
	let from = 0;
	for (const found of text.matchAll(FOUND)) {
		const url = trim(found[0]);
		const href = safeHttpUrl(url);
		if (!href) continue;
		if (found.index > from) pieces.push({ text: text.slice(from, found.index) });
		pieces.push({ text: url, href });
		from = found.index + url.length;
	}
	if (from < text.length) pieces.push({ text: text.slice(from) });
	return pieces;
}

/** Rich parser for notes, profiles, tasks, and messages: URLs + email addresses. */
export function parseRichText(
	text: string,
	options: { emails?: boolean; compactUrls?: boolean } = {}
): Piece[] {
	const { emails = true, compactUrls = false } = options;
	const pattern = emails ? FOUND_WITH_EMAIL : FOUND;
	const pieces: Piece[] = [];
	let from = 0;
	for (const found of text.matchAll(pattern)) {
		const raw = found[0];
		const isUrl = /^(?:https?:\/\/|www\.)/i.test(raw);
		if (isUrl) {
			const url = trim(raw);
			const href = safeHttpUrl(url);
			if (!href) continue;
			if (found.index > from) pieces.push({ text: text.slice(from, found.index) });
			pieces.push({
				text: url,
				href,
				kind: 'url',
				...(compactUrls && url.length > 52 ? { label: compactUrlLabel(url) } : {})
			});
			from = found.index + url.length;
		} else {
			// Skip email matches immediately preceded by `/` or `@` (e.g., URL paths).
			const prev = found.index > 0 ? text[found.index - 1] : '';
			if (prev === '/' || prev === '@') continue;
			if (found.index > from) pieces.push({ text: text.slice(from, found.index) });
			pieces.push({ text: raw, href: `mailto:${raw}`, kind: 'email' });
			from = found.index + raw.length;
		}
	}
	if (from < text.length) pieces.push({ text: text.slice(from) });
	return pieces;
}

const EMOJI_GRAPHEME = /\p{Extended_Pictographic}/u;
const NON_EMOJI_CHARS = /[\p{L}\p{N}\p{P}\p{S}]/u;
const GRAPHEME_SEGMENTER =
	typeof Intl !== 'undefined' && 'Segmenter' in Intl
		? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
		: undefined;

/** True when a message is solely 1 to 3 emoji (with optional whitespace), suitable for jumbo display. */
export function isEmojiOnly(text: string): boolean {
	const trimmed = text.trim();
	if (!trimmed || trimmed.length > 32) return false;
	const parts = GRAPHEME_SEGMENTER
		? [...GRAPHEME_SEGMENTER.segment(trimmed)].map((s) => s.segment).filter((s) => s.trim())
		: [...trimmed].filter((s) => s.trim());
	if (parts.length < 1 || parts.length > 3) return false;
	return parts.every(
		(part) =>
			EMOJI_GRAPHEME.test(part) &&
			!/^[0-9#*]$/.test(part) &&
			(!NON_EMOJI_CHARS.test(part) || EMOJI_GRAPHEME.test(part))
	);
}

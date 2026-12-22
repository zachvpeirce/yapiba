import { describe, expect, it } from 'vitest';
import {
	compactUrlLabel,
	isEmojiOnly,
	linkify,
	mapsUrl,
	parseRichText,
	safeHttpUrl
} from './linkify.ts';

const links = (text: string) =>
	linkify(text)
		.filter((p) => p.href)
		.map((p) => [p.text, p.href]);

describe('linkify', () => {
	it('finds links and keeps the words around them', () => {
		expect(linkify('See https://example.com/a?b=1 now')).toEqual([
			{ text: 'See ' },
			{ text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
			{ text: ' now' }
		]);
	});
	it('takes www. addresses as https', () => {
		expect(links('go to www.example.com')).toEqual([
			['www.example.com', 'https://www.example.com/']
		]);
	});
	it('leaves sentence punctuation out', () => {
		expect(links('Try https://example.com/x, or https://example.org.')).toEqual([
			['https://example.com/x', 'https://example.com/x'],
			['https://example.org', 'https://example.org/']
		]);
	});
	it('keeps a bracket only when it was opened inside the address', () => {
		expect(links('(https://example.com/a)')[0][0]).toBe('https://example.com/a');
		expect(links('https://en.wikipedia.org/wiki/Foo_(bar)')[0][0]).toBe(
			'https://en.wikipedia.org/wiki/Foo_(bar)'
		);
	});
	it('never links other schemes', () => {
		expect(links('javascript:alert(1) ftp://example.com data:text/html,x')).toEqual([]);
	});
	it('leaves plain text alone', () => {
		expect(linkify('hello')).toEqual([{ text: 'hello' }]);
		expect(linkify('')).toEqual([]);
	});
});

describe('parseRichText', () => {
	it('links both URLs and email addresses safely', () => {
		const pieces = parseRichText('Email alex@example.com or visit https://example.org/docs.');
		expect(pieces.filter((p) => p.href)).toEqual([
			{ text: 'alex@example.com', href: 'mailto:alex@example.com', kind: 'email' },
			{ text: 'https://example.org/docs', href: 'https://example.org/docs', kind: 'url' }
		]);
	});
	it('can skip email linking when requested', () => {
		const pieces = parseRichText('Write alex@example.com', { emails: false });
		expect(pieces).toEqual([{ text: 'Write alex@example.com' }]);
	});
	it('compacts long URLs when requested while preserving full href', () => {
		const long =
			'https://photos.example.com/albums/2026/moab-climbing-trip/day-one-highlights-gallery';
		const pieces = parseRichText(long, { compactUrls: true });
		expect(pieces[0].href).toBe(long);
		expect(pieces[0].label).toBe(compactUrlLabel(long));
		expect(pieces[0].label!.length).toBeLessThanOrEqual(48);
	});
});

describe('safeHttpUrl & mapsUrl', () => {
	it('validates http/https and optional bare hostnames while blocking unsafe schemes', () => {
		expect(safeHttpUrl('https://example.com')).toBe('https://example.com/');
		expect(safeHttpUrl('example.com/team', true)).toBe('https://example.com/team');
		expect(safeHttpUrl('example.com/team', false)).toBeUndefined();
		expect(safeHttpUrl('javascript:alert(1)', true)).toBeUndefined();
		expect(safeHttpUrl('data:text/html,hi', true)).toBeUndefined();
	});
	it('encodes street addresses for maps', () => {
		expect(mapsUrl('123 Main St, Boulder, CO')).toBe(
			'https://maps.google.com/?q=123%20Main%20St%2C%20Boulder%2C%20CO'
		);
	});
});

describe('isEmojiOnly', () => {
	it('matches 1 to 3 standalone emojis', () => {
		expect(isEmojiOnly('👍')).toBe(true);
		expect(isEmojiOnly('❤️ 🎉')).toBe(true);
		expect(isEmojiOnly('😂🙌🔥')).toBe(true);
	});
	it('rejects text, numbers, empty strings, and 4+ emojis', () => {
		expect(isEmojiOnly('')).toBe(false);
		expect(isEmojiOnly('Sounds good 👍')).toBe(false);
		expect(isEmojiOnly('123')).toBe(false);
		expect(isEmojiOnly('👍❤️😂🎉')).toBe(false);
	});
});

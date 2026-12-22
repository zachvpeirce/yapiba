import { describe, expect, it } from 'vitest';
import { plainText, previewText } from './plain.ts';

describe('messages that arrive as HTML', () => {
	it('reads as it would in the app it came from', () => {
		const html =
			'<p>They asked:<br>Hi there,<br>Two things:</p>\n<ul>\n<li>Did you?</li>\n<li><strong>Would</strong> you?</li>\n</ul>';
		expect(plainText(html)).toBe('They asked:\nHi there,\nTwo things:\n\n• Did you?\n• Would you?');
		expect(plainText('<ol><li>One</li><li>Two</li></ol>')).toBe('1. One\n2. Two');
		expect(plainText('<blockquote><p>Said before</p></blockquote><p>Yes</p>')).toBe(
			'> Said before\nYes'
		);
	});

	it('keeps where a link goes', () => {
		const a = (href: string, words: string) => plainText(`<a href="${href}">${words}</a>`);
		expect(a('https://example.com/a', 'https://example.com/a')).toBe('https://example.com/a');
		expect(a('http://example.com/', 'example.com')).toBe('example.com');
		expect(a('https://example.com/a/long/path', 'example.com/a/lo…')).toBe(
			'https://example.com/a/long/path'
		);
		expect(a('https://example.org/x', 'my bank')).toBe('my bank (https://example.org/x)');
		expect(a('https://matrix.to/#/@sam:x', 'Sam')).toBe('Sam');
		expect(a('javascript:alert(1)', 'tap')).toBe('tap');
	});

	it('leaves ordinary writing alone', () => {
		for (const text of ['I <3 this', 'use <username> here', 'if a<b and c>d', 'two\n\n\n\nlines']) {
			expect(plainText(text)).toBe(text);
		}
	});

	it('copes with a preview cut off part way', () => {
		expect(previewText('<p>Hello<br>there <a href="https://exa')).toBe('Hello\nthere ');
	});
});

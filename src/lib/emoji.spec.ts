import { describe, expect, it } from 'vitest';
import { buildIndex, closeShortcode, findTrigger, insert, search } from './emoji.ts';

const index = buildIndex(
	[
		{
			hexcode: '1F604',
			unicode: '😄',
			label: 'grinning face with smiling eyes',
			order: 3,
			tags: ['happy']
		},
		{ hexcode: '1F642', unicode: '🙂', label: 'slightly smiling face', order: 9, tags: ['smile'] },
		{ hexcode: '1F44D', unicode: '👍', label: 'thumbs up', order: 20, tags: ['yes'] },
		{ hexcode: '1F389', unicode: '🎉', label: 'party popper', order: 30, tags: ['celebrate'] },
		{ hexcode: '1F600', unicode: '😀', label: 'grinning face', order: 1 },
		{ hexcode: '1F9FF', unicode: '🧿', label: 'nazar amulet', order: 40 }
	],
	{
		'1F604': 'smile',
		'1F642': 'slightly_smiling_face',
		'1F44D': ['+1', 'thumbsup'],
		'1F389': 'tada',
		'1F600': 'grinning'
	}
);

describe('finding a shortcut being typed', () => {
	it('opens after a colon and two letters', () => {
		expect(findTrigger('hi :sm', 6)).toEqual({ start: 3, query: 'sm' });
		expect(findTrigger(':TA', 3)).toEqual({ start: 0, query: 'ta' });
		expect(findTrigger('line\n:+1', 8)).toEqual({ start: 5, query: '+1' });
	});

	it('stays shut for things that are not shortcuts', () => {
		for (const [text, caret] of [
			['hi :s', 5],
			['see you at 10:30', 16],
			['a :) b', 3],
			['https://x.com', 13],
			['ok: yes', 7],
			['hi :smile: there', 16]
		] as const) {
			expect(findTrigger(text, caret), text).toBeUndefined();
		}
	});

	it('works in the middle of a message', () => {
		expect(findTrigger('hi :tada there', 8)).toEqual({ start: 3, query: 'tada' });
	});
});

describe('searching', () => {
	it('puts names that begin with it first, in the usual emoji order', () => {
		expect(search(index, 'smi').map((e) => e.char)).toEqual(['😄', '🙂']);
	});

	it('finds by other words, after the names', () => {
		expect(search(index, 'celeb').map((e) => e.char)).toEqual(['🎉']);
		expect(search(index, 'happy').map((e) => e.char)).toEqual(['😄']);
	});

	it('finds an alias and an exact name before a longer one', () => {
		expect(search(index, 'thumbsup')[0].char).toBe('👍');
		expect(search(index, '+1')[0].char).toBe('👍');
		expect(search(index, 'smile')[0].char).toBe('😄');
	});

	it('finds nothing for nothing, and skips emoji with no name', () => {
		expect(search(index, '')).toEqual([]);
		expect(search(index, 'nazar')).toEqual([]);
		expect(search(index, 'zzz')).toEqual([]);
	});

	it('keeps the list short', () => {
		expect(search(index, 'a', 2)).toHaveLength(2);
	});
});

describe('putting one in', () => {
	const [smile] = search(index, 'smile');

	it('replaces the shortcut and leaves a space to carry on typing', () => {
		expect(insert('hi :smi', 7, { start: 3, query: 'smi' }, smile)).toEqual({
			text: 'hi 😄 ',
			caret: 6
		});
	});

	it('does not double a space that is already there', () => {
		const edit = insert('hi :smi there', 7, { start: 3, query: 'smi' }, smile);
		expect(edit.text).toBe('hi 😄 there');
		expect(edit.text.slice(edit.caret)).toBe('there');
	});
});

describe('a name closed with a colon', () => {
	it('turns into the emoji at once', () => {
		expect(closeShortcode(index, 'nice :tada:', 11)).toEqual({ text: 'nice 🎉', caret: 7 });
		expect(closeShortcode(index, ':+1: ok', 4)).toEqual({ text: '👍 ok', caret: 2 });
	});

	it('leaves an unknown name alone', () => {
		expect(closeShortcode(index, ':nope:', 6)).toBeUndefined();
		expect(closeShortcode(index, 'at 10:30:', 9)).toBeUndefined();
	});
});

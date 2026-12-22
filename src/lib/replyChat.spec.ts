import { describe, expect, it } from 'vitest';
import { replyChat } from './replyChat.ts';
import type { Conversation } from './types.ts';

const chat = (id: string, channel: string, day: number, away = false): Conversation => ({
	id,
	channel,
	kind: 'direct',
	participantIds: [],
	lastAt: new Date(Date.UTC(2026, 11, day)),
	...(away && { away })
});

const oldWa = chat('old-wa', 'WhatsApp', 9, true);
const oldGv = chat('old-gv', 'Google Voice', 8, true);
const wa = chat('wa', 'WhatsApp', 2);
const signal = chat('signal', 'Signal', 3);

describe('where the reply box points', () => {
	it('never defaults to a chat that cannot be sent in', () => {
		expect(replyChat([oldWa, wa, signal], '')?.id).toBe('signal');
	});

	it('moves from an old chat to the one on the same channel', () => {
		expect(replyChat([oldWa, wa, signal], 'old-wa')?.id).toBe('wa');
		expect(replyChat([oldWa, wa, signal], 'old-wa', true)?.id).toBe('wa');
	});

	it('changes channel for an old chat only where nothing was written for it', () => {
		expect(replyChat([oldGv, signal], 'old-gv')?.id).toBe('signal');
		expect(replyChat([oldGv, signal], 'old-gv', true)?.id).toBe('old-gv');
	});

	it('still shows an old chat where there is no other', () => {
		expect(replyChat([oldWa, oldGv], '')?.id).toBe('old-wa');
		expect(replyChat([oldWa, oldGv], 'old-gv')?.id).toBe('old-gv');
	});

	it('keeps what you picked', () => {
		expect(replyChat([wa, signal], 'wa')?.id).toBe('wa');
	});
});

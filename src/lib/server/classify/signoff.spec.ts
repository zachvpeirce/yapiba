import { describe, expect, it } from 'vitest';
import { signOff } from './signoff.ts';
import { modelState } from './state.ts';

/** Made-up messages from them, a minute apart. */
const of = (...texts: string[]) => {
	const messages = texts.map((text, i) => ({
		at: new Date(Date.UTC(2026, 5, 1, 18, i)),
		fromMe: false,
		text
	}));
	return signOff(modelState({ channel: 'SMS', messages }, messages.at(-1)!.at)!);
};

describe('sign-offs', () => {
	it('knows messages that only close', () => {
		for (const text of ['Ok', 'Sounds good!', 'thanks so much 🙏', 'Perfect, see you then', '👍']) {
			expect(of(text), text).toBe(true);
		}
		expect(of('ok', 'thank you')).toBe(true);
	});

	it('leaves anything with more to it', () => {
		for (const text of ['Ok?', 'Ok but what time', 'Thanks, can you send the address', '5']) {
			expect(of(text), text).toBe(false);
		}
		expect(of('My flight is cancelled', 'ok')).toBe(false);
	});
});

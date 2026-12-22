import { describe, expect, it } from 'vitest';
import { judge } from './reply.ts';

/** Made-up messages, hours apart, from a Monday in June. */
const of = (...said: [number, 'me' | 'them', string][]) =>
	judge(
		'SMS',
		said.map(([hours, who, text]) => ({
			at: new Date(Date.UTC(2026, 5, 1, 18 + hours)),
			fromMe: who === 'me',
			text
		}))
	);

describe('what the app decides', () => {
	it('looks only at what came after your answer', () => {
		expect(of([0, 'them', 'Lunch today?'], [1, 'me', 'yes'], [2, 'them', 'ok']).soon).toBeNull();
	});

	it('says how soon', () => {
		expect(of([0, 'them', 'Ready to meet now?']).soon).toBe('now');
		expect(of([0, 'them', 'Dinner tomorrow?']).soon).toBe('day');
		expect(of([0, 'them', 'Here is the photo']).soon).toBeNull();
	});

	it('has nothing to say when you wrote last', () => {
		expect(of([0, 'them', 'Dinner tomorrow?'], [1, 'me', 'ok'])).toEqual({ soon: null });
	});
});

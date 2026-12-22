import { describe, expect, it } from 'vitest';
import { modelState } from './state.ts';
import { urgency } from './urgency.ts';

/** A made-up message, sent on a Monday in June. */
const of = (text: string) => {
	const at = new Date('2026-06-01T18:00:00Z');
	return urgency(modelState({ channel: 'SMS', messages: [{ at, fromMe: false, text }] }, at)!);
};

describe('how soon, by rules', () => {
	it('reads a time in something asked or proposed', () => {
		expect(of('Ready to meet now?').soon).toBe('now');
		expect(of('Are you free tonight').soon).toBe('now');
		expect(of('Want to grab dinner tomorrow?').soon).toBe('day');
		expect(of('Can you do Wednesday?').soon).toBe('day');
		expect(of('Want to hike Friday?').soon).toBe('week');
		expect(of('Lunch next week?').soon).toBe('week');
	});

	it('ignores a time in passing, and words that only contain one', () => {
		expect(of('Had a great time today').soon).toBe('week');
		expect(of('Do you know Snowmass?').reasons).toEqual(['nothing pressing']);
	});

	it('moves a sensitive topic up one step', () => {
		expect(of('Dad is in the hospital')).toEqual({ soon: 'day', reasons: ['sensitive topic'] });
		expect(of('Surgery is tomorrow, can you drive me?').soon).toBe('now');
	});

	it('takes urgent words at their word', () => {
		expect(of('Need the keys ASAP').soon).toBe('now');
	});
});

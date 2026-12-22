/**
 * What your timing says you felt about a burst. A guess: you may have answered in person, or
 * forgotten. The raw delay is stored, so changing these needs no rebuild.
 */
import { zonedFormat } from '../../general.ts';
import { dayKey, fromHomeInput } from '../../rules.ts';

export const SETTINGS = {
	/** Longest wait, in seconds, for each label. Longer than `week` counts as no reply. */
	now: 3600,
	day: 24 * 3600,
	week: 7 * 24 * 3600,
	/** For messages arriving in these hours, home time, the clock starts when they end. */
	nightFrom: 22,
	nightTo: 7
};
export type Settings = typeof SETTINGS;

export const SOON = ['now', 'day', 'week'] as const;
export type Soon = (typeof SOON)[number];
export type Label = Soon | 'none';

const HOUR_FMT = zonedFormat('en-GB', { hour: '2-digit', hourCycle: 'h23' });
const homeHour = (at: Date) => Number(HOUR_FMT().format(at));

export function clockStart(at: Date, settings: Settings = SETTINGS): Date {
	const hour = homeHour(at);
	const late = hour >= settings.nightFrom;
	if (!late && hour >= settings.nightTo) return at;
	const morning = `${String(settings.nightTo).padStart(2, '0')}:00`;
	return fromHomeInput(`${dayKey(at, late ? 1 : 0)}T${morning}`)!;
}

/** `delaySeconds` runs from their message to your answer; null when you never answered. */
export function labelOf(at: Date, delaySeconds: number | null, settings: Settings = SETTINGS) {
	if (delaySeconds === null) return 'none' as Label;
	const replied = at.getTime() + delaySeconds * 1000;
	const waited = Math.max(0, (replied - clockStart(at, settings).getTime()) / 1000);
	return SOON.find((label) => waited <= settings[label]) ?? ('none' as Label);
}

type Timed = { at: string; delaySeconds: number | null; flagged: boolean };

/** The timing's answer. One you flagged needed a reply, whatever the timing says. */
export function timing(example: Timed, settings: Settings = SETTINGS) {
	const label = labelOf(new Date(example.at), example.delaySeconds, settings);
	return {
		label,
		needsReply: label !== 'none' || example.flagged,
		soon: label === 'none' ? undefined : label,
		/** You did answer, but after the longest limit. */
		late: label === 'none' && example.delaySeconds !== null
	};
}

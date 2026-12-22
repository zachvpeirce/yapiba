/**
 * How soon, by rules. Pure, and a starting list: add a rule here, with a made-up example in
 * urgency.spec.ts. It reads only their newest unanswered messages.
 */
import type { Soon } from './labels.ts';
import type { ModelState } from './state.ts';

/** Urgent whatever else it says. */
const URGENT = /\b(asap|urgent(ly)?|emergency|right now|call me (now|back))\b/;

/** A time only presses when something is being asked or proposed. */
const ASKING =
	/\?|\b(want to|wanna|let me know|lmk|can you|could you|are you|you free|we should|let's|lets|down to|rsvp)\b/;

const TODAY =
	/\b(now|today|tonight|this (morning|afternoon|evening)|in (a few|an?|\d{1,3}) ?(min|mins|minutes|hour|hours))\b/;
const TOMORROW = /\b(tomorrow|tmrw|tmr)\b/;
const LATER = /\bnext (week|month)\b/;

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Subjects that deserve a quicker answer. */
const SENSITIVE =
	/\b(hospital|emergency room|surgery|diagnos\w+|cancer|biopsy|accident|passed away|died|funeral|miscarriage|divorce|broke up|break ?up|laid off|lost (my|his|her|their) job|got fired|depressed|panic attack|scared|crying|not (doing )?(ok|okay|well)|struggling)\b/;

/** Days from the message to the soonest weekday or weekend it names. */
function daysAway(text: string, weekday: string): number | undefined {
	const from = DAYS.indexOf(weekday.toLowerCase());
	const named = DAYS.filter((day) => new RegExp(`\\b${day}\\b`).test(text));
	if (/\bthis weekend\b/.test(text)) named.push(from === 0 ? 'sunday' : 'saturday');
	const away = named.map((day) => (DAYS.indexOf(day) - from + 7) % 7);
	return away.length ? Math.min(...away) : undefined;
}

export function urgency(state: ModelState): { soon: Soon; reasons: string[] } {
	const text = state.message.texts.join('\n').toLowerCase().replaceAll('’', "'");
	const found: { level: number; why: string }[] = [];
	/** 0 now, 1 within a day, 2 within a week. */
	const add = (level: number, why: string) => found.push({ level, why });

	if (URGENT.test(text)) add(0, 'says it is urgent');
	if (ASKING.test(text)) {
		const away = daysAway(text, state.message.weekday);
		if (TODAY.test(text) || away === 0) add(0, 'a time today');
		else if (TOMORROW.test(text) || (away !== undefined && away <= 2)) {
			add(1, 'a time in the next two days');
		} else if (LATER.test(text) || away !== undefined) add(2, 'a later time');
	}
	let level = Math.min(2, ...found.map((f) => f.level));
	if (SENSITIVE.test(text)) {
		add(level, 'sensitive topic');
		level = Math.max(0, level - 1);
	}
	return {
		soon: (['now', 'day', 'week'] as const)[level],
		reasons: found.length ? found.map((f) => f.why) : ['nothing pressing']
	};
}

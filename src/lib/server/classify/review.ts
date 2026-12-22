/**
 * The hand check: which examples to ask about, what is shown, and what each key does. Pure; the
 * terminal part is in cli.ts.
 */
import { createHash } from 'node:crypto';
import type { Example } from './dataset.ts';
import { timing } from './labels.ts';
import { render } from './systemone.ts';

/** How many to check by hand, and how many of them from one person. */
export const SAMPLE = 40;
export const EACH = 2;
/** "You normally answer them": this share of at least this many earlier bursts. */
export const USUALLY = 0.7;
export const EARLIER = 3;
/** The share of examples, the newest, held back for the final report. */
export const HELD_BACK = 0.2;

export function split(examples: Example[]) {
	const sorted = [...examples].sort((a, b) => a.at.localeCompare(b.at));
	const cut = Math.floor(sorted.length * (1 - HELD_BACK));
	return { older: sorted.slice(0, cut), newest: sorted.slice(cut) };
}

/** Mixed up, but the same every run. */
export const shuffled = <T extends { id: string }>(list: T[]) =>
	list
		.map((item) => ({ item, key: createHash('sha256').update(item.id).digest('hex') }))
		.sort((a, b) => a.key.localeCompare(b.key))
		.map((x) => x.item);

/**
 * Where what you did does not settle it: a saved contact you normally answer, and this time you
 * did not within a week. Everywhere else your behaviour is the answer.
 */
export function surprising(e: Example) {
	return (
		e.saved &&
		!e.muted &&
		!timing(e).needsReply &&
		e.personBursts >= EARLIER &&
		(e.personRate ?? 0) >= USUALLY
	);
}

/** One from each person, then a second from each, so a busy chat cannot fill the list. */
export function spread(examples: Example[], size: number, each = Infinity): Example[] {
	const queues = new Map<string, Example[]>();
	for (const e of shuffled(examples)) {
		const queue = queues.get(e.person);
		if (queue) queue.push(e);
		else queues.set(e.person, [e]);
	}
	const picked: Example[] = [];
	for (let turn = 0; turn < each && picked.length < size; turn++) {
		const round = [...queues.values()].flatMap((q) => q.slice(turn, turn + 1));
		if (!round.length) break;
		picked.push(...round.slice(0, size - picked.length));
	}
	return picked;
}

/** The ids to ask about. */
export const pickSample = (examples: Example[], size = SAMPLE) =>
	shuffled(spread(examples.filter(surprising), size, EACH)).map((e) => e.id);

export type Answer = { id: string; needs: 'yes' | 'no' | 'unsure' };

export type Step =
	{ kind: 'answer'; answer: Answer } | { kind: 'back' } | { kind: 'stop' } | { kind: 'ignore' };

export function press(key: string, id: string): Step {
	if (key === 'q' || key === '\u0003') return { kind: 'stop' };
	if (key === 'b') return { kind: 'back' };
	const needs = ({ y: 'yes', n: 'no', s: 'unsure' } as const)[key];
	return needs ? { kind: 'answer', answer: { id, needs } } : { kind: 'ignore' };
}

/** Message text must not be able to move the cursor or change the terminal. */
export const plain = (text: string) =>
	// eslint-disable-next-line no-control-regex
	text.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '');

/** What you see: the same as the model. */
export function screen(example: Example, place: string) {
	return [
		place,
		'',
		plain(render(example.state)),
		'',
		'You usually answer them, and did not answer this within a week.',
		'Did it need a reply?  y yes   n no   s not sure',
		'(b back one, q stop; answers are saved as you go)'
	].join('\n');
}

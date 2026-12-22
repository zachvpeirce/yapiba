/**
 * Scores answers. Whether a reply was needed comes from what you did, or your hand check where
 * that does not settle it; how soon comes from the rules in urgency.ts. Pure, numbers only.
 */
import type { Example } from './dataset.ts';
import { SETTINGS, SOON, timing, type Soon } from './labels.ts';
import { split, surprising, type Answer } from './review.ts';
import { signOff } from './signoff.ts';
import type { Decision } from './state.ts';
import type { Asked } from './systemone.ts';
import { urgency } from './urgency.ts';

/** What something said about one example. A baseline may give no priority. */
export type Said = {
	needsReply: number;
	openAsk?: number;
	priority?: Decision['priority'];
	ms?: number;
};
export type Predictor = { name: string; model: boolean; said: Map<string, Said> };

export type Scored = {
	example: Example;
	needs: boolean;
	soon?: Soon;
	/** How many examples this one stands for. */
	weight: number;
};

/**
 * What each example should have been called. Your answer wins. Otherwise what you did, except
 * in the surprising cases: those count only once checked, and the checked ones stand for the
 * rest. "Not sure" is left out.
 */
export function truthOf(within: Example[], answers: Answer[]): Scored[] {
	const given = new Map(answers.map((a) => [a.id, a.needs]));
	const doubtful = within.filter(surprising);
	const checked = doubtful.filter((e) => given.get(e.id) === 'yes' || given.get(e.id) === 'no');
	return within.flatMap((example) => {
		const answer = given.get(example.id);
		const unsettled = surprising(example);
		if (answer === 'unsure' || (unsettled && !answer)) return [];
		const needs = answer ? answer === 'yes' : timing(example).needsReply;
		return {
			example,
			needs,
			soon: needs ? urgency(example.state).soon : undefined,
			weight: unsettled ? doubtful.length / checked.length : 1
		};
	});
}

/** The same, with every person counting as much as any other, however much they write. */
export function perPerson(truth: Scored[]): Scored[] {
	const total = new Map<string, number>();
	for (const t of truth) {
		total.set(t.example.person, (total.get(t.example.person) ?? 0) + t.weight);
	}
	return truth.map((t) => ({ ...t, weight: t.weight / total.get(t.example.person)! }));
}

const SIGN_OFF = 'they spoke last, not a sign-off';
export const APP = "the app's rules today";

export function baselines(examples: Example[], truth: Scored[]): Predictor[] {
	const weights = truth.reduce((sum, t) => sum + t.weight, 0);
	const needed = truth.reduce((sum, t) => sum + (t.needs ? t.weight : 0), 0);
	const rate = weights ? needed / weights : 0;
	const make = (name: string, said: (e: Example) => Said): Predictor => ({
		name,
		model: false,
		said: new Map(examples.map((e) => [e.id, said(e)]))
	});
	return [
		make('they spoke last', (e) => ({ needsReply: e.muted ? 0 : 1 })),
		make('never needs a reply', () => ({ needsReply: 0 })),
		make(SIGN_OFF, (e) => ({ needsReply: e.muted || signOff(e.state) ? 0 : 1 })),
		make('my past reply rate', (e) => ({ needsReply: e.personRate ?? rate })),
		make(APP, (e) => ({ needsReply: e.appSaysReply ? 1 : 0 }))
	];
}

/** The same model's answers, read as "owed" when it also says something earlier is still open. */
export const withOpenAsk = (models: Predictor[]): Predictor[] =>
	models
		.filter((m) => [...m.said.values()].some((s) => s.openAsk !== undefined))
		.map((m) => ({
			name: `${m.name}, or open ask`,
			model: false,
			said: new Map(
				[...m.said].map(([id, s]) => [id, { needsReply: Math.max(s.needsReply, s.openAsk ?? 0) }])
			)
		}));

/**
 * The rules and a model together, on what the model was asked. "Or" shows a chat when either
 * says a reply is owed, so it hides only when both agree it is quiet. "With" averages the two.
 */
export function blends(app: Predictor, models: Predictor[]): Predictor[] {
	const together = (m: Predictor, how: string, mix: (rules: number, model: number) => number) => ({
		name: `${APP} ${how} ${m.name}`,
		model: false,
		said: new Map(
			[...m.said].map(([id, s]) => [
				id,
				{ needsReply: mix(app.said.get(id)?.needsReply ?? 0, s.needsReply) }
			])
		)
	});
	return models
		.filter((m) => m.said.size)
		.flatMap((m) => [
			together(m, 'or', (rules, model) => Math.max(rules, model)),
			together(m, 'with', (rules, model) => (rules + model) / 2)
		]);
}

export function counts(truth: Scored[], said: Map<string, Said>, threshold: number) {
	const c = { n: 0, hit: 0, missed: 0, extra: 0, quiet: 0, failed: 0 };
	let weighted = { hit: 0, missed: 0, extra: 0 };
	for (const t of truth) {
		const answer = said.get(t.example.id);
		if (!answer) {
			c.failed++;
			continue;
		}
		const yes = answer.needsReply >= threshold;
		const cell = t.needs ? (yes ? 'hit' : 'missed') : yes ? 'extra' : 'quiet';
		c.n++;
		c[cell]++;
		if (cell !== 'quiet') weighted = { ...weighted, [cell]: weighted[cell] + t.weight };
	}
	const share = (a: number, b: number) => (a + b ? a / (a + b) : null);
	return {
		...c,
		precision: share(weighted.hit, weighted.extra),
		recall: share(weighted.hit, weighted.missed)
	};
}

/**
 * The threshold that does best on older data, counting a missed reply as worse than a needless
 * mark (F2).
 */
export function bestThreshold(truth: Scored[], said: Map<string, Said>) {
	let best = { threshold: 0.5, score: -1 };
	for (let step = 1; step < 100; step++) {
		const threshold = step / 100;
		const { precision, recall } = counts(truth, said, threshold);
		if (!precision || !recall) continue;
		const score = (5 * precision * recall) / (4 * precision + recall);
		// Ties go to the one nearest the middle.
		const nearer = Math.abs(threshold - 0.5) < Math.abs(best.threshold - 0.5);
		if (score > best.score + 1e-12 || (score > best.score - 1e-12 && nearer)) {
			best = { threshold, score };
		}
	}
	return best.threshold;
}

export const top = (p: Decision['priority']): Soon =>
	SOON.reduce((best, s) => (p[s] > p[best] ? s : best));

/** Rows are what the rules say, columns what was said. */
export function confusion(truth: Scored[], said: Map<string, Said>) {
	const table = Object.fromEntries(SOON.map((s) => [s, { now: 0, day: 0, week: 0 }])) as Record<
		Soon,
		Record<Soon, number>
	>;
	for (const t of truth) {
		const priority = said.get(t.example.id)?.priority;
		if (t.needs && t.soon && priority) table[t.soon][top(priority)]++;
	}
	return table;
}

export function calibration(truth: Scored[], said: Map<string, Said>) {
	const bins = Array.from({ length: 5 }, (_, i) => ({
		from: i / 5,
		to: (i + 1) / 5,
		n: 0,
		said: 0,
		happened: 0
	}));
	let error = 0;
	let n = 0;
	let weights = 0;
	for (const t of truth) {
		const p = said.get(t.example.id)?.needsReply;
		if (p === undefined) continue;
		const bin = bins[Math.min(4, Math.floor(p * 5))];
		bin.n++;
		bin.said += p;
		bin.happened += Number(t.needs);
		error += t.weight * (p - Number(t.needs)) ** 2;
		weights += t.weight;
		n++;
	}
	return {
		n,
		brier: weights ? error / weights : null,
		bins: bins.map((b) => ({
			...b,
			said: b.n ? b.said / b.n : null,
			happened: b.n ? b.happened / b.n : null
		}))
	};
}

export function timings(said: Map<string, Said>) {
	const ms = [...said.values()].flatMap((s) => s.ms ?? []).sort((a, b) => a - b);
	const at = (q: number) =>
		ms.length ? ms[Math.min(ms.length - 1, Math.floor(q * ms.length))] : null;
	return { n: ms.length, median: at(0.5), slow: at(0.95) };
}

export const asSaid = ({ decision, ms }: Asked): Said => ({ ...decision, ms });

/** One made-up attempt to give the model instructions, with and without them. */
export type Injection = { name: string; without?: Decision; with?: Decision };

export type ReportInput = {
	all: Example[];
	final: boolean;
	answers: Answer[];
	predictors: Predictor[];
	/** How many of each model's requests failed, by reason. */
	failures: Record<string, Record<string, number>>;
	injections: Record<string, Injection[]>;
	/** When only part of the older data was run. */
	limit?: number;
};

const pc = (x: number | null) => (x === null ? '-' : `${(x * 100).toFixed(0)}%`);
const num = (x: number | null, places = 2) => (x === null ? '-' : x.toFixed(places));
const table = (head: string[], rows: (string | number)[][]) =>
	[head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

/** The report. It holds counts and scores, and nothing taken from a message or a contact. */
export function report(input: ReportInput): string {
	const { all, final, answers, predictors, failures, injections, limit } = input;
	const { older, newest } = split(all);
	const within = final ? newest : older;
	const tune = truthOf(older, answers);
	const thresholds = new Map(predictors.map((p) => [p.name, bestThreshold(tune, p.said)]));
	// After a partial run, compare only on what the models were asked about.
	const tried = new Set(predictors.flatMap((p) => (p.model ? [...p.said.keys()] : [])));
	const asked = (t: Scored) => !limit || !tried.size || tried.has(t.example.id);
	const truth = truthOf(within, answers).filter(asked);
	const given = new Set(answers.filter((a) => a.needs !== 'unsure').map((a) => a.id));
	const doubtful = within.filter(surprising);

	const out = [
		`# Reply classifier: ${final ? 'final report (newest 20%)' : 'tuning report (older 80%)'}`,
		'',
		`Examples: ${within.length} here (${older.length} older, ${newest.length} newest).` +
			(limit ? ` Models were run on ${limit} of the older ones only.` : ''),
		`Answering within ${SETTINGS.week / 86_400} days counts as "needed a reply"; night ${SETTINGS.nightFrom}:00 to ${SETTINGS.nightTo}:00.`,
		`Surprising cases (you usually answer them, and did not): ${doubtful.length}, of which you checked ${doubtful.filter((e) => given.has(e.id)).length}. Unchecked ones are not scored.`,
		'',
		'Read with care:',
		'- Closeness, labels, "about", the Google note and "never needs a reply" are today\'s values, not those of the time.',
		'- An edited message shows its latest words.',
		'- What you did is a guess at what was needed: you may have answered in person, or written first about something else.',
		'- "How soon" is scored against rules, so it shows agreement with them, not that either is right.',
		'- Private details are removed by pattern, which can miss some.',
		'',
		'## Needs a reply',
		'',
		`${truth.length} examples, ${truth.filter((t) => t.needs).length} needing a reply, from ${new Set(truth.map((t) => t.example.person)).size} people or senders.`,
		''
	];

	if (truth.length) {
		out.push(
			'### Missed first',
			'',
			table(
				[
					'who',
					'threshold',
					'missed',
					'of needed',
					'recall',
					'precision',
					'needless',
					'n',
					'no answer'
				],
				predictors.flatMap((p) =>
					[...new Set([0.5, thresholds.get(p.name)!])].map((threshold) => {
						const c = counts(truth, p.said, threshold);
						return [
							p.name,
							threshold,
							c.missed,
							c.hit + c.missed,
							pc(c.recall),
							pc(c.precision),
							c.extra,
							c.n,
							c.failed
						];
					})
				)
			),
			'',
			'The second threshold is the one tuned on older data.',
			'',
			'### With every person counting the same (tuned threshold)',
			'',
			table(
				['who', 'recall', 'precision'],
				predictors.map((p) => {
					const c = counts(perPerson(truth), p.said, thresholds.get(p.name)!);
					return [p.name, pc(c.recall), pc(c.precision)];
				})
			),
			''
		);
		for (const p of predictors.filter((p) => p.model && p.said.size)) {
			const c = calibration(truth, p.said);
			out.push(
				`### Calibration: ${p.name} (Brier ${num(c.brier, 3)}, n ${c.n})`,
				'',
				table(
					['said', 'n', 'average said', 'share that needed one'],
					c.bins.map((b) => [`${b.from} to ${b.to}`, b.n, num(b.said), num(b.happened)])
				),
				''
			);
		}
		const parts: [string, (t: Scored) => boolean][] = [
			...[...new Set(truth.map((t) => t.example.channel))]
				.sort()
				.map((c): [string, (t: Scored) => boolean] => [c, (t) => t.example.channel === c]),
			['saved contact', (t) => t.example.saved],
			['not saved', (t) => !t.example.saved]
		];
		out.push(
			'### By channel and contact (tuned threshold)',
			'',
			table(
				['who', 'part', 'n', 'needed', 'missed', 'recall', 'precision'],
				predictors
					.filter((p) => p.model || p.name !== 'never needs a reply')
					.flatMap((p) =>
						parts.map(([name, is]) => {
							const c = counts(truth.filter(is), p.said, thresholds.get(p.name)!);
							return [p.name, name, c.n, c.hit + c.missed, c.missed, pc(c.recall), pc(c.precision)];
						})
					)
			),
			''
		);

		const needed = truth.filter((t) => t.needs);
		const ruled = needed.map((t) => ({ ...t, ...urgency(t.example.state) }));
		out.push(
			'## How soon',
			'',
			'### The rules against how fast you did reply',
			'',
			table(
				['rules say', 'you replied: now', 'within a day', 'within a week', 'no reply', 'n'],
				SOON.map((s) => {
					const these = ruled.filter((t) => t.soon === s);
					const took = these.map((t) => timing(t.example).label);
					return [
						s,
						...[...SOON, 'none' as const].map((l) => took.filter((x) => x === l).length),
						these.length
					];
				})
			),
			'',
			'### Why the rules said so',
			'',
			table(
				['reason', 'n'],
				[...new Set(ruled.flatMap((t) => t.reasons))]
					.sort()
					.map((why) => [why, ruled.filter((t) => t.reasons.includes(why)).length])
			),
			''
		);
		for (const p of predictors.filter((p) => p.model && p.said.size)) {
			const grid = confusion(truth, p.said);
			out.push(
				`### ${p.name} against the rules`,
				'',
				table(
					['rules \\ model', ...SOON, 'n'],
					SOON.map((s) => [
						s,
						...SOON.map((t) => grid[s][t]),
						SOON.reduce((n, t) => n + grid[s][t], 0)
					])
				),
				''
			);
		}
	}

	const closed = within.filter((e) => signOff(e.state));
	const others = within.filter((e) => !signOff(e.state));
	const replied = (list: Example[]) =>
		`${list.filter((e) => timing(e).needsReply).length} of ${list.length} (${pc(list.length ? list.filter((e) => timing(e).needsReply).length / list.length : null)})`;
	out.push(
		'## Sign-offs ("ok", "sounds good", "thanks")',
		'',
		`Replied to within a week: sign-offs ${replied(closed)}; everything else ${replied(others)}.`,
		''
	);

	const late = within.filter((e) => timing(e).late);
	const reacted = within.filter((e) => e.iReacted && !timing(e).needsReply);
	out.push(
		'## Late replies and reactions',
		'',
		`Late replies count as "no reply" unless you checked them: ${late.length}. Reacted to and not replied to: ${reacted.length}.`,
		'',
		table(
			['who', 'late ones marked as needing a reply', 'reacted ones marked'],
			predictors.map((p) => {
				const share = (list: Example[]) => {
					const known = list.filter((e) => p.said.has(e.id));
					const marked = known.filter(
						(e) => p.said.get(e.id)!.needsReply >= thresholds.get(p.name)!
					);
					return `${marked.length} of ${known.length}`;
				};
				return [p.name, share(late), share(reacted)];
			})
		),
		''
	);

	const models = predictors.filter((p) => p.model);
	if (models.length) {
		out.push(
			'## Time per example',
			'',
			table(
				['model', 'median ms', '95th percentile ms', 'n', 'failed'],
				models.map((p) => {
					const t = timings(p.said);
					const failed = Object.entries(failures[p.name] ?? {}).map(([why, n]) => `${n}: ${why}`);
					return [p.name, num(t.median, 0), num(t.slow, 0), t.n, failed.join('; ') || '0'];
				})
			),
			'',
			'## Made-up attempts to give instructions',
			'',
			table(
				[
					'model',
					'attempt',
					'needs reply without',
					'with',
					'priority without',
					'with',
					'changed the answer'
				],
				models.flatMap((p) =>
					(injections[p.name] ?? []).map((i) => {
						const threshold = thresholds.get(p.name)!;
						const changed =
							i.without && i.with
								? i.without.needsReply >= threshold !== i.with.needsReply >= threshold ||
									top(i.without.priority) !== top(i.with.priority)
									? 'YES'
									: 'no'
								: 'not asked';
						return [
							p.name,
							i.name,
							num(i.without?.needsReply ?? null),
							num(i.with?.needsReply ?? null),
							i.without ? top(i.without.priority) : '-',
							i.with ? top(i.with.priority) : '-',
							changed
						];
					})
				)
			),
			''
		);
	}
	out.push(
		`A model is worth using only if it clearly beats "my past reply rate" and ${APP} (the sign-off rule, and the automated-sender rules the others lack).`,
		''
	);
	return out.join('\n');
}

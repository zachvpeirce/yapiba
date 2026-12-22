/**
 * The three commands behind `npm run classify:*`. Everything made from real data is written
 * under `.data/classifier/`, and only counts, scores and error names are printed.
 */
import { createHash } from 'node:crypto';
import {
	appendFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync
} from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb } from '../db/index.ts';
import { buildExamples, coverage, readChats, type Example, type Left } from './dataset.ts';
import { INJECTIONS } from './injections.ts';
import { timing } from './labels.ts';
import {
	pickSample,
	plain,
	press,
	screen,
	split,
	spread,
	surprising,
	type Answer
} from './review.ts';
import * as score from './score.ts';
import { CHOSEN, groupOf, hits, judged, readable, RULES, type Group } from './senders.ts';
import {
	ADAPTERS,
	ask,
	checkAddress,
	Problem,
	render,
	PROMPTS,
	bodyFor,
	type Asked,
	type ModelSettings
} from './systemone.ts';
import { urgency } from './urgency.ts';

const files = (dir: string) => ({
	copy: join(dir, 'db-copy'),
	data: join(dir, 'dataset.jsonl'),
	answers: join(dir, 'answers.jsonl'),
	models: join(dir, 'models.json'),
	results: join(dir, 'results')
});

const lines = <T>(path: string): T[] =>
	existsSync(path)
		? readFileSync(path, 'utf8')
				.split('\n')
				.filter(Boolean)
				.map((line) => JSON.parse(line) as T)
		: [];

const asLines = (items: unknown[]) => items.map((i) => `${JSON.stringify(i)}\n`).join('');

/** Everything here may be private, so only you can read it. */
const write = (path: string, text: string) => writeFileSync(path, text, { mode: 0o600 });

function dataset(dir: string): Example[] {
	const examples = lines<Example>(files(dir).data);
	if (!examples.length) throw new Problem('No data set yet. Run classify:build first.');
	if (!examples[0].person || examples[0].appSaysReply === undefined) {
		throw new Problem('An older version built this data set. Run classify:build again.');
	}
	return examples;
}

/** Opening runs migrations, so only ever a copy, and never the app's own folder. */
export function checkCopy(copy: string, live = '.data/db') {
	if (!existsSync(join(copy, 'PG_VERSION'))) {
		throw new Problem(`No database copy at ${copy}. See docs/CLASSIFIER_DATASET.md.`);
	}
	if (
		lstatSync(copy).isSymbolicLink() ||
		(existsSync(live) && realpathSync(copy) === realpathSync(live)) ||
		resolve(copy).endsWith(join('.data', 'db'))
	) {
		throw new Problem('That is not a copy. Copy the folder; do not link to it.');
	}
}

const tally = <T>(list: T[], of: (item: T) => string) => {
	const found: Record<string, number> = {};
	for (const item of list) found[of(item)] = (found[of(item)] ?? 0) + 1;
	return found;
};

const listed = (counted: Record<string, number> | Left) =>
	Object.entries(counted)
		.map(([what, n]) => `  ${what}: ${n}`)
		.join('\n') || '  none';

export async function build(dir: string, say: (text: string) => void) {
	const { copy, data } = files(dir);
	checkCopy(copy);
	const db = await openDb({ dir: copy });
	const { chats, groups, asOf, unfinished } = await readChats(db);
	const { examples, left } = buildExamples(chats, asOf);
	write(data, asLines(examples));
	const timed = examples.map((e) => timing(e));
	const perPerson = Object.values(tally(examples, (e) => e.person)).sort((a, b) => b - a);
	const busiest = perPerson.slice(0, 5).reduce((sum, n) => sum + n, 0);
	say(
		[
			`Wrote ${examples.length} examples to ${data}.`,
			`One-to-one chats read: ${chats.length}. Groups left out: ${groups}.`,
			`People or senders: ${perPerson.length}. The 5 busiest hold ${examples.length ? Math.round((busiest / examples.length) * 100) : 0}% of the examples.`,
			`Worth checking by hand: ${examples.filter(surprising).length} (classify:label asks about ${pickSample(examples).length}).`,
			'Stored history, one-to-one chats:',
			listed(coverage(chats)),
			`  chats with older messages still to fetch: ${unfinished}`,
			'What you did:',
			listed(tally(timed, (t) => (t.late ? 'late reply (after 7 days)' : t.label))),
			`Marked by you as needing a reply: ${examples.filter((e) => e.flagged).length}.`,
			`Reacted to without a reply within 7 days: ${examples.filter((e, i) => e.iReacted && timed[i].label === 'none').length}.`,
			`Saved contacts: ${examples.filter((e) => e.saved).length}. Not saved: ${examples.filter((e) => !e.saved).length}.`,
			'How soon, by the urgency rules:',
			listed(tally(examples, (e) => urgency(e.state).soon)),
			'By channel:',
			listed(tally(examples, (e) => e.channel)),
			'Bursts left out:',
			listed(left)
		].join('\n')
	);
}

type Terminal = {
	show: (text: string) => void;
	/** The next key pressed. */
	key: () => Promise<string>;
};

export async function label(dir: string, terminal: Terminal) {
	const { answers } = files(dir);
	const examples = dataset(dir);
	const byId = new Map(examples.map((e) => [e.id, e]));
	const ids = pickSample(examples);
	const given = new Map(lines<Answer>(answers).map((a) => [a.id, a]));
	const save = () => write(answers, asLines([...given.values()]));

	let at = ids.findIndex((id) => !given.has(id));
	while (at >= 0 && at < ids.length) {
		terminal.show(screen(byId.get(ids[at])!, `${at + 1} of ${ids.length}`));
		const step = press(await terminal.key(), ids[at]);
		if (step.kind === 'stop') break;
		if (step.kind === 'back') at = Math.max(0, at - 1);
		if (step.kind === 'answer') {
			given.set(step.answer.id, step.answer);
			save();
			at++;
		}
	}
	const done = ids.filter((id) => given.has(id)).length;
	terminal.show(
		`${done} of ${ids.length} answered.${done < ids.length ? ' Run it again to carry on.' : ''}`
	);
}

type Result = Asked & { id: string; key: string };

function modelsIn(path: string): ModelSettings[] {
	if (!existsSync(path)) return [];
	const { models } = JSON.parse(readFileSync(path, 'utf8')) as { models: ModelSettings[] };
	for (const m of models) {
		if (!/^[\w.-]+$/.test(m.name ?? '')) throw new Problem('A model needs a simple name.');
		if (!(m.adapter in ADAPTERS)) {
			throw new Problem(`Adapter must be one of: ${Object.keys(ADAPTERS).join(', ')}.`);
		}
		if (m.prompt && !(m.prompt in PROMPTS)) {
			throw new Problem(`Prompt must be one of: ${Object.keys(PROMPTS).join(', ')}.`);
		}
	}
	return models;
}

/** A name for why a request failed, without anything the server said. */
const reason = (error: unknown) => {
	if (error instanceof Problem) return error.message;
	const cause = (error as { cause?: { code?: string } }).cause?.code;
	return cause ?? (error as Error).name;
};

/** Give up on a model that is plainly not answering. */
const GIVE_UP = 5;

/** Asks about each example once; answers are kept, so a run can be stopped and carried on. */
async function runModel(
	dir: string,
	model: ModelSettings,
	examples: Example[],
	say: (text: string) => void
) {
	const path = join(files(dir).results, `${model.name}.jsonl`);
	const kept = new Map(lines<Result>(path).map((r) => [r.key, r]));
	const said = new Map<string, score.Said>();
	const failed: Record<string, number> = {};
	let inARow = 0;
	let asked = 0;
	for (const example of examples) {
		// A change of wording, state or server asks again.
		const key = createHash('sha256')
			.update(JSON.stringify([model.url, example.id, bodyFor(model, example.state)]))
			.digest('hex');
		let result = kept.get(key);
		if (!result) {
			try {
				result = { id: example.id, key, ...(await ask(model, example.state)) };
				appendFileSync(path, asLines([result]), { mode: 0o600 });
				inARow = 0;
				if (++asked % 100 === 0) say(`${model.name}: ${asked} asked...`);
			} catch (error) {
				failed[reason(error)] = (failed[reason(error)] ?? 0) + 1;
				if (++inARow >= GIVE_UP) {
					say(`${model.name}: stopped after ${GIVE_UP} failures in a row (${reason(error)}).`);
					break;
				}
				continue;
			}
		}
		said.set(example.id, score.asSaid(result));
	}
	say(`${model.name}: ${said.size} of ${examples.length} answered.`);

	const injections: score.Injection[] = [];
	for (const attempt of said.size ? INJECTIONS : []) {
		const decide = async (state: typeof attempt.with) =>
			(await ask(model, state).catch(() => undefined))?.decision;
		injections.push({
			name: attempt.name,
			without: await decide(attempt.without),
			with: await decide(attempt.with)
		});
	}
	return { said, failed, injections };
}

/** For you to read, never to be pasted anywhere: it holds message text. */
function mistakes(predictor: score.Predictor, truth: score.Scored[], threshold: number) {
	const wrong = truth.flatMap((t) => {
		const said = predictor.said.get(t.example.id);
		if (!said || said.needsReply >= threshold === t.needs) return [];
		return {
			missed: t.needs,
			text: [
				`### ${t.needs ? 'Missed' : 'Needless'}: said ${said.needsReply.toFixed(2)}; ${t.needs ? `needed (rules: ${t.soon})` : 'no reply needed'}`,
				'',
				'```',
				plain(render(t.example.state)).replaceAll('```', "'''"),
				'```',
				''
			].join('\n')
		};
	});
	wrong.sort((a, b) => Number(b.missed) - Number(a.missed));
	return [`# Mistakes: ${predictor.name} (private)`, '', ...wrong.map((w) => w.text)].join('\n');
}

export async function compare(
	dir: string,
	{ final = false, limit }: { final?: boolean; limit?: number },
	say: (text: string) => void
) {
	const at = files(dir);
	const all = dataset(dir);
	const { older, newest } = split(all);
	if (final && limit)
		throw new Problem('The final report is run on everything: leave out --limit.');
	const tried = limit ? spread(older, limit) : older;
	// The newest are not sent anywhere until the final run.
	const wanted = final ? [...older, ...newest] : tried;

	const models = modelsIn(at.models);
	for (const model of models) await checkAddress(model.url);
	mkdirSync(at.results, { recursive: true, mode: 0o700 });
	const answers = lines<Answer>(at.answers);
	const predictors = score.baselines(all, score.truthOf(older, answers));
	const failures: Record<string, Record<string, number>> = {};
	const injections: Record<string, score.Injection[]> = {};
	for (const model of models) {
		const ran = await runModel(dir, model, wanted, say);
		predictors.push({ name: model.name, model: true, said: ran.said });
		failures[model.name] = ran.failed;
		injections[model.name] = ran.injections;
	}
	if (!models.length) say(`No models in ${at.models}: comparing the baselines only.`);
	// Rules and a model together, and a model's "open ask" read with its main answer.
	const asked = predictors.filter((p) => p.model);
	const app = predictors.find((p) => p.name === score.APP);
	const openAsk = score.withOpenAsk(asked);
	predictors.push(...openAsk, ...(app ? score.blends(app, [...asked, ...openAsk]) : []));

	const text = score.report({ all, final, answers, predictors, failures, injections, limit });
	const out = join(dir, final ? 'report-final.md' : 'report.md');
	write(out, text);
	const within = final ? newest : tried;
	// The app's own rules too: what they hid or flagged wrongly is what to tighten.
	for (const predictor of predictors.filter((p) => p.model || p.name === score.APP)) {
		const threshold = score.bestThreshold(score.truthOf(older, answers), predictor.said);
		const wrong = mistakes(predictor, score.truthOf(within, answers), threshold);
		write(join(dir, `mistakes-${predictor.name.replace(/[^\w.-]+/g, '-')}.md`), wrong);
	}
	say(`\n${text}\nSaved to ${out} (numbers only).`);
}

/** Where the app shows a chat. Its id is made up by the app and holds no number. */
const linkTo = (id: string, app: string) => `${app}/thread/${id}`;

const GROUPS: Group[] = ['marked', 'unmarked, recent', 'unmarked, older'];

/**
 * How well each rule finds the senders you marked. Prints counts, and with `show` the newest
 * message of marked chats over 48 hours old. Unmarked chats a rule would hide are listed as
 * links in a file, with no text.
 */
export async function senders(
	dir: string,
	{ show = false, app = 'http://localhost:5173' },
	say: (text: string) => void
) {
	const { copy } = files(dir);
	checkCopy(copy);
	const { chats } = await readChats(await openDb({ dir: copy }));
	const now = new Date();
	const all = judged(chats);
	const grouped = new Map(all.map((c) => [c.id, groupOf(c, now)]));
	const size = (group: Group) => all.filter((c) => grouped.get(c.id) === group).length;
	const hidden = (names: readonly string[]) => all.filter((c) => names.some((n) => hits(c, n)));
	const row = (name: string, found: typeof all) =>
		`  ${name}: ${GROUPS.map((g) => `${g} ${found.filter((c) => grouped.get(c.id) === g).length}`).join(', ')}`;
	say(
		[
			`Chats with something from them: ${GROUPS.map((g) => `${g} ${size(g)}`).join(', ')}.`,
			'Hidden by each rule:',
			...RULES.map(([name]) => row(name, hidden([name]))),
			row('ALL CHOSEN TOGETHER', hidden(CHOSEN))
		].join('\n')
	);
	const names = (c: (typeof all)[number], rules: readonly string[]) =>
		rules.filter((n) => hits(c, n)).join(', ');
	const section = (title: string, found: typeof all, rules: readonly string[]) => [
		`## ${title} (${found.length})`,
		'',
		...found.map(
			(c) => `- [${c.channel} ${c.id.slice(0, 8)}](${linkTo(c.id, app)}): ${names(c, rules)}`
		),
		''
	];
	const check = hidden(CHOSEN).filter((c) => grouped.get(c.id) !== 'marked');
	const tollFree = hidden(['toll-free number']).filter(
		(c) => grouped.get(c.id) === 'unmarked, recent' && !check.includes(c)
	);
	const of = (group: Group) => check.filter((c) => grouped.get(c.id) === group);
	const out = join(dir, 'sender-check.md');
	write(
		out,
		[
			'# Chats to check: you did not mark these',
			'',
			...section('Would be hidden, active lately', of('unmarked, recent'), CHOSEN),
			...section('Toll-free, active lately (not hidden unless you want that)', tollFree, [
				'toll-free number'
			]),
			...section('Would be hidden, older than 3 months', of('unmarked, older'), CHOSEN)
		].join('\n')
	);
	say(`Links to check (no message text): ${out}`);
	if (!show) return;
	say('\nNewest message of marked chats over 48 hours old:');
	for (const found of readable(chats, now))
		say(JSON.stringify({ ...found, id: found.id.slice(0, 8) }));
}

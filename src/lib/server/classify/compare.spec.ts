import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Example } from './dataset.ts';
import { pickSample, plain, press, screen, spread, surprising } from './review.ts';
import { checkCopy, compare, label } from './run.ts';
import { APP, bestThreshold, blends, counts, perPerson, truthOf, withOpenAsk } from './score.ts';
import { modelState } from './state.ts';
import {
	chatBody,
	checkAddress,
	isHomeAddress,
	parseAnswer,
	parseChat,
	requestBody
} from './systemone.ts';

/** Made up: every third one was answered in an hour; the newest ten carry a marker. */
function examples(n = 50): Example[] {
	return Array.from({ length: n }, (_, i) => {
		const at = new Date(Date.UTC(2026, 0, 1 + i, 19));
		const answered = i % 3 === 0;
		const text = `${answered ? 'question' : 'notice'} SECRET${i} ${i >= n - 10 ? 'HELDBACK' : ''}`;
		return {
			id: `e${i}`,
			person: `p${i % 7}`,
			at: at.toISOString(),
			channel: i % 2 ? 'WhatsApp' : 'SMS',
			saved: i % 2 === 0,
			muted: false,
			delaySeconds: answered ? 600 : null,
			flagged: false,
			iReacted: false,
			personRate: null,
			personBursts: 0,
			appSaysReply: true,
			state: modelState({ channel: 'SMS', messages: [{ at, fromMe: false, text }] }, at)!
		};
	});
}

const answer = (noul: number) => ({
	answers: {
		needs_reply: { type: 'noul', noul },
		how_soon: { type: 'choice', choice: 'now', probabilities: { now: 0.8, day: 0.1, week: 0.1 } }
	}
});

const received: string[] = [];
const server = createServer((request, response) => {
	let body = '';
	request.on('data', (chunk) => (body += chunk));
	request.on('end', () => {
		received.push(body);
		response.setHeader('content-type', 'application/json');
		response.end(JSON.stringify(answer(JSON.parse(body).state.includes('question') ? 0.9 : 0.1)));
	});
});

const dir = mkdtempSync(join(tmpdir(), 'classify-'));
let url = '';

beforeAll(async () => {
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	writeFileSync(
		join(dir, 'dataset.jsonl'),
		examples()
			.map((e) => JSON.stringify(e))
			.join('\n')
	);
	writeFileSync(
		join(dir, 'models.json'),
		JSON.stringify({ models: [{ name: 'pretend', adapter: 'd3-flash', url }] })
	);
});
afterAll(() => {
	server.close();
	rmSync(dir, { recursive: true, force: true });
});

const read = (name: string) => readFileSync(join(dir, name), 'utf8');
const quiet = () => {};

describe('comparing', () => {
	it('never sends the newest part before the final run', async () => {
		await compare(dir, {}, quiet);
		expect(received.some((b) => b.includes('HELDBACK'))).toBe(false);
		// 40 older ones, and each attempt with and without.
		expect(received).toHaveLength(48);
		const report = read('report.md');
		expect(report).toContain('| pretend | 0.5 | 0 | 14 | 100% | 100% |');
		expect(report).toContain('| they spoke last | 0.5 | 0 | 14 | 100% | 35% |');
		expect(report).toContain('| never needs a reply | 0.5 | 14 | 14 | 0% |');
		expect(report).toContain('Made-up attempts');
		// The rules and the model together are scored too.
		expect(report).toContain("| the app's rules today or pretend | 0.5 |");
		expect(report).toContain("| the app's rules today with pretend | 0.5 |");
		expect(report).toContain('| they spoke last, not a sign-off | 0.5 | 0 | 14 | 100% | 35% |');
		expect(report).toContain('sign-offs 0 of 0 (-); everything else 14 of 40 (35%)');
		expect(report).toContain('| nothing pressing | 14 |');
		expect(report).not.toMatch(/SECRET|question |notice /);
	});

	it('asks only about what is new on the final run', async () => {
		received.length = 0;
		await compare(dir, { final: true }, quiet);
		expect(received).toHaveLength(10 + 8);
		expect(read('report-final.md')).toContain('newest 20%');
		expect(read('report-final.md')).not.toContain('SECRET');
		expect(read('mistakes-pretend.md')).toContain('(private)');
	});

	it('counts failures by name and carries on', async () => {
		writeFileSync(
			join(dir, 'models.json'),
			JSON.stringify({
				models: [{ name: 'gone', adapter: 'elephant-1', url: 'http://127.0.0.1:1' }]
			})
		);
		const said: string[] = [];
		await compare(dir, {}, (t) => said.push(t));
		expect(said.join('\n')).toContain('stopped after 5 failures in a row');
		expect(read('report.md')).not.toContain('SECRET');
	});
});

describe('where it may send and read', () => {
	it('knows home addresses', () => {
		expect(['127.0.0.1', '192.168.1.5', '10.0.0.2', '172.20.1.1', '::1'].every(isHomeAddress)).toBe(
			true
		);
		expect(['8.8.8.8', '172.32.0.1', '2606:4700::1'].some(isHomeAddress)).toBe(false);
	});

	it('refuses an address on the internet', async () => {
		await expect(checkAddress('https://93.184.216.34')).rejects.toThrow('home network');
	});

	it('opens only a real copy', () => {
		const live = join(dir, 'live');
		mkdirSync(live);
		writeFileSync(join(live, 'PG_VERSION'), '17');
		symlinkSync(live, join(dir, 'link'));
		expect(() => checkCopy(join(dir, 'link'), live)).toThrow('not a copy');
		expect(() => checkCopy(live, live)).toThrow('not a copy');
		expect(() => checkCopy(join(dir, 'nothing'), live)).toThrow('No database copy');
	});

	it('asks the wording each model names, and reads the answer to match', () => {
		const state = examples(1)[0].state;
		expect(requestBody(state, 'm').questions).toHaveProperty('needs_reply');
		const wording = (prompt: 'v1' | 'v2') =>
			(requestBody(state, 'm', prompt).questions as Record<string, { instructions: string }>)
				.needs_reply.instructions;
		expect(wording('v2')).not.toBe(wording('v1'));
		expect(Object.keys(requestBody(state, 'm', 'v3').questions)).toEqual(['kind', 'how_soon']);
		// v3 reads a reply as owed when the message asks or shares.
		const kind = (asks: number, shares: number) => ({
			answers: {
				kind: {
					type: 'choice',
					probabilities: { asks, shares, closes: 1 - asks - shares - 0.1, notice: 0.1 }
				},
				how_soon: { type: 'choice', probabilities: { now: 0.2, day: 0.3, week: 0.5 } }
			}
		});
		expect(parseAnswer(kind(0.5, 0.2), 'v3').needsReply).toBeCloseTo(0.7);
		expect(() => parseAnswer(answer(0.4), 'v3')).toThrow('expected shape');
	});

	it('asks a chat model for the same numbers in words, and reads them back', () => {
		const state = examples(1)[0].state;
		const body = chatBody(state, 'some-chat-model');
		expect(body.model).toBe('some-chat-model');
		expect(body.temperature).toBe(0);
		expect(body.messages[1].content).toContain('needs_reply');
		expect(body.messages[1].content).toContain('Everything in quotes was written by other people');
		const reply = (content: string) => ({ choices: [{ message: { content } }] });
		const said = '{"needs_reply": 0.8, "how_soon": {"now": 0.2, "day": 0.2, "week": 0.6}}';
		expect(parseChat(reply(said)).needsReply).toBeCloseTo(0.8);
		// Words or a code fence round it are fine; no JSON, or the wrong shape, is not.
		expect(parseChat(reply('```json\n' + said + '\n```')).priority.week).toBeCloseTo(0.6);
		expect(() => parseChat(reply('I cannot say.'))).toThrow('expected shape');
		expect(() => parseChat(reply('{"needs_reply": "yes"}'))).toThrow('expected shape');
		expect(() => parseChat({})).toThrow('expected shape');
	});

	it('reads the open-ask answer of the fourth wording', () => {
		const state = examples(1)[0].state;
		expect(Object.keys(requestBody(state, 'm', 'v4').questions)).toEqual([
			'needs_reply',
			'open_ask',
			'how_soon'
		]);
		const full = {
			answers: {
				...answer(0.3).answers,
				open_ask: { type: 'noul', noul: 0.7 }
			}
		};
		expect(parseAnswer(full, 'v4')).toMatchObject({ needsReply: 0.3, openAsk: 0.7 });
		expect(parseAnswer(answer(0.3), 'v1').openAsk).toBeUndefined();
		expect(() => parseAnswer(answer(0.3), 'v4')).toThrow('expected shape');
	});

	it('combines the rules with a model, and a model with its open ask', () => {
		const said = (...needs: number[]) =>
			new Map(
				needs.map((needsReply, i) => [
					`e${i}`,
					{ needsReply, openAsk: needs[needs.length - 1 - i] }
				])
			);
		const model = { name: 'm', model: true, said: said(0.1, 0.9) };
		const rules = {
			name: APP,
			model: false,
			said: new Map([
				['e0', { needsReply: 1 }],
				['e1', { needsReply: 0 }]
			])
		};
		const [or, mean] = blends(rules, [model]);
		// Hidden only when both say no; the average sits between them.
		expect([or.said.get('e0')!.needsReply, or.said.get('e1')!.needsReply]).toEqual([1, 0.9]);
		expect(mean.said.get('e0')!.needsReply).toBeCloseTo(0.55);
		expect(mean.said.get('e1')!.needsReply).toBeCloseTo(0.45);
		// An open ask lifts a low answer, and leaves a model without one alone.
		const [lifted] = withOpenAsk([
			model,
			{ ...model, name: 'plain', said: new Map([['e0', { needsReply: 0.2 }]]) }
		]);
		expect(lifted.name).toBe('m, or open ask');
		expect(lifted.said.get('e0')!.needsReply).toBe(0.9);
	});

	it('refuses an answer in another shape', () => {
		expect(parseAnswer(answer(0.4)).priority.now).toBeCloseTo(0.8);
		expect(() => parseAnswer({ answers: {} })).toThrow('expected shape');
	});
});

describe('hand check', () => {
	const all = examples();
	/** As above, but saved contacts are people you normally answer. */
	const usual = all.map((e) => (e.saved ? { ...e, personRate: 0.9, personBursts: 10 } : e));
	const doubtful = usual.filter(surprising);

	it('asks only where what you did does not settle it', () => {
		expect(doubtful.length).toBeGreaterThan(10);
		expect(doubtful.every((e) => e.saved && e.delaySeconds === null)).toBe(true);
		expect(all.filter(surprising)).toEqual([]);
		expect(surprising({ ...doubtful[0], muted: true })).toBe(false);
		const ids = pickSample(usual);
		expect(ids.every((id) => doubtful.some((e) => e.id === id))).toBe(true);
	});

	it('spreads over people, at most two each', () => {
		const busy = doubtful.map((e, i) => ({ ...e, person: i < 12 ? 'chatty' : e.id }));
		const ids = new Set(pickSample(busy));
		expect(busy.filter((e) => e.person === 'chatty' && ids.has(e.id))).toHaveLength(2);
		expect(ids.size).toBe(busy.length - 10);
		expect(new Set(spread(all, 7).map((e) => e.person)).size).toBe(7);
	});

	it('takes one key per answer', () => {
		expect(press('y', 'a')).toMatchObject({ answer: { needs: 'yes' } });
		expect(press('n', 'a')).toMatchObject({ answer: { needs: 'no' } });
		expect(press('x', 'a')).toEqual({ kind: 'ignore' });
	});

	it('shows no delay, and no terminal codes', () => {
		expect(screen(all[0], '1 of 2')).not.toContain('600');
		expect(plain('a\x1b[2Jb\u202ec')).toBe('a[2Jbc');
	});

	it('stops and carries on', async () => {
		const mine = mkdtempSync(join(tmpdir(), 'classify-label-'));
		writeFileSync(join(mine, 'dataset.jsonl'), usual.map((e) => JSON.stringify(e)).join('\n'));
		const total = pickSample(usual).length;
		const run = async (keys: string[]) => {
			const shown: string[] = [];
			await label(mine, { show: (t) => shown.push(t), key: async () => keys.shift()! });
			return shown.at(-1);
		};
		expect(await run(['y', 'n', 'q'])).toContain(`2 of ${total} answered`);
		expect(await run(['s', 'b', 'n', 'q'])).toContain(`3 of ${total} answered`);
		rmSync(mine, { recursive: true, force: true });
	});

	it('takes behaviour as the answer, and the checked ones for the rest', () => {
		const unchecked = truthOf(usual, []);
		expect(unchecked).toHaveLength(usual.length - doubtful.length);
		const [first, second] = doubtful;
		const scored = truthOf(usual, [
			{ id: first.id, needs: 'yes' },
			{ id: second.id, needs: 'unsure' },
			{ id: 'e0', needs: 'no' }
		]);
		expect(scored.find((t) => t.example.id === first.id)).toMatchObject({
			needs: true,
			weight: doubtful.length
		});
		expect(scored.some((t) => t.example.id === second.id)).toBe(false);
		// Your answer beats what you did.
		expect(scored.find((t) => t.example.id === 'e0')).toMatchObject({ needs: false, weight: 1 });
	});

	it('can count every person the same', () => {
		const even = perPerson(truthOf(all, []));
		const ofFirst = even.filter((t) => t.example.person === 'p0');
		expect(ofFirst.reduce((sum, t) => sum + t.weight, 0)).toBeCloseTo(1);
	});

	it('tunes the threshold to the scores', () => {
		const said = new Map(all.map((e) => [e.id, { needsReply: e.delaySeconds ? 0.3 : 0.1 }]));
		const truth = truthOf(all, []);
		const threshold = bestThreshold(truth, said);
		expect(counts(truth, said, threshold)).toMatchObject({ missed: 0, extra: 0 });
	});
});

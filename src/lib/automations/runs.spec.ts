import { describe, expect, it } from 'vitest';
import { parseAutomationYaml } from './index.ts';
import { decisionScores, keptOutput } from './runs.ts';

describe('what a run keeps', () => {
	it('drops the raw reply when it was read into fields, and cuts long text', () => {
		const kept = keptOutput({
			text: '{"open":true}',
			open: true,
			reason: 'x'.repeat(5000),
			list: [1]
		});
		expect(Object.keys(kept)).toEqual(['open', 'reason', 'list']);
		expect(String(kept.reason)).toHaveLength(1001);
		expect(kept.list).toBe('[1]');
		expect(keptOutput({ text: 'A plain answer' })).toEqual({ text: 'A plain answer' });
	});

	it('sets decision scores against the numbers the rule checks', () => {
		const parsed = parseAutomationYaml(`name: Gate
on:
  kind: task.created
steps:
  - id: gate
    action: decision.ask
    agent: gate
  - action: stop
    if: 'steps.gate.owed < 0.35 && steps.gate.soon.now >= 0.5'
`);
		if (!parsed.ok) throw new Error(parsed.error);
		expect(decisionScores(parsed.config, 'gate', { owed: 0.2, soon: { now: 0.1 } })).toEqual([
			{ key: 'owed', value: 0.2, thresholds: [{ op: '<', value: 0.35 }] },
			{ key: 'soon', value: { now: 0.1 }, thresholds: [{ option: 'now', op: '>=', value: 0.5 }] }
		]);
	});
});

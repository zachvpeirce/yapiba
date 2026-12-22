import { describe, expect, it } from 'vitest';
import {
	dryRunRule,
	formatRuleConfig,
	parseRuleConfig,
	RULE_BLUEPRINTS,
	summarizeRule,
	type RuleConfig
} from './rulePreview.ts';
import { sample } from './sample.ts';

const now = new Date('2026-12-14T18:00:00Z');
const { people, tasks } = sample(now);
const day = 24 * 3_600_000;
const lastContact: Record<string, Date> = {
	alex: new Date(now.getTime() - 2 * day),
	priya: new Date(now.getTime() - 10 * day),
	sam: new Date(now.getTime() - 1 * day),
	jordan: new Date(now.getTime() - 120 * day),
	morgan: new Date(now.getTime() - 75 * day),
	casey: new Date(now.getTime() - 90 * day)
};

describe('parseRuleConfig', () => {
	it('round-trips valid starter blueprints cleanly', () => {
		for (const bp of RULE_BLUEPRINTS) {
			const parsed = parseRuleConfig(formatRuleConfig(bp));
			expect(parsed).toEqual({ ok: true, config: bp });
		}
	});

	it('accepts an explicit send_message rule action and previews it cleanly', () => {
		const attempt = JSON.stringify({
			name: 'Auto-send',
			trigger: { kind: 'quiet_days', days: 60 },
			when: { excludeDoNotContact: true },
			then: { action: 'send_message', text: 'Hey {{firstName}}!' }
		});
		const result = parseRuleConfig(attempt);
		expect(result.ok).toBe(true);
		if (result.ok) {
			const matched = dryRunRule(result.config, people, tasks, lastContact, now);
			expect(matched[0].previewAction).toBe('Send message: “Hey Jordan!”');
		}
	});

	it('reports syntax and schema errors clearly', () => {
		expect(parseRuleConfig('{bad').ok).toBe(false);
		expect(parseRuleConfig('{}').ok).toBe(false);
	});
});

describe('dryRunRule & summarizeRule', () => {
	it('evaluates quiet_days, labels, channels, and interpolates templates', () => {
		const config: RuleConfig = {
			name: 'Keep in touch',
			trigger: { kind: 'quiet_days', days: 60 },
			when: { excludeDoNotContact: true },
			then: {
				action: 'create_task',
				taskType: 'reach-out',
				priority: 'Medium',
				title: 'Say hi to {{firstName}}'
			}
		};
		const matched = dryRunRule(config, people, tasks, lastContact, now);
		expect(matched.map((m) => m.id)).toEqual(['jordan', 'morgan']);
		expect(matched[0].previewAction).toContain('Say hi to Jordan');
		expect(summarizeRule(config)).toBe(
			'Quiet 60+ days · Any tier → Create medium-priority reach-out task'
		);
	});

	it('evaluates birthday_within_days and waiting_days triggers', () => {
		const bday = dryRunRule(RULE_BLUEPRINTS[1], people, tasks, lastContact, now);
		expect(bday.map((m) => m.id)).toEqual(['sam']);

		const waiting = dryRunRule(RULE_BLUEPRINTS[2], people, tasks, lastContact, now);
		expect(waiting.map((m) => m.id)).toEqual(['alex']);
	});
});

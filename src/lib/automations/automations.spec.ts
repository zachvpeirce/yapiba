import { describe, expect, it } from 'vitest';
import {
	AUTOMATION_BLUEPRINTS,
	evaluateCondition,
	evaluateValue,
	formatAutomationYaml,
	hasOutboundSendStep,
	nextScheduledRun,
	parseAutomationYaml,
	renderTemplate,
	summarizeAutomation
} from './index.ts';

describe('YAML automation parser & schema', () => {
	it('parses every built-in blueprint cleanly and produces readable summaries', () => {
		for (const bp of AUTOMATION_BLUEPRINTS) {
			const parsed = parseAutomationYaml(bp.yaml);
			expect(parsed.ok, `Blueprint ${bp.id} failed: ${parsed.ok ? '' : parsed.error}`).toBe(true);
			if (parsed.ok) {
				expect(summarizeAutomation(parsed.config).length).toBeGreaterThan(10);
				const roundTripped = parseAutomationYaml(formatAutomationYaml(parsed.config));
				expect(roundTripped.ok).toBe(true);
			}
		}
	});

	it('reports exact line numbers for invalid YAML syntax', () => {
		const res = parseAutomationYaml('name: Broken\non:\n  kind: [unclosed');
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.error).toContain('Invalid YAML');
			expect(res.line).toBeDefined();
		}
	});

	it('parses explicit outbound message, contact update, and task update steps cleanly', () => {
		const yaml = `
name: Explicit auto-send & contact update
on:
  kind: message.received
steps:
  - action: person.update
    addLabels: [vip]
  - action: person.note
    text: "Auto-acknowledged"
  - action: branch
    cases:
      - if: "true"
        steps:
          - action: message.send
            text: "Got your note, {{person.firstName}}!"
          - action: message.schedule
            text: "Checking back in!"
            inMinutes: 60
`;
		const res = parseAutomationYaml(yaml);
		expect(res.ok).toBe(true);
		if (res.ok) {
			expect(hasOutboundSendStep(res.config.steps)).toBe(true);
			expect(summarizeAutomation(res.config)).toContain('update contact → add note');
		}
		const sendOnly = parseAutomationYaml(`
name: Direct reply
on:
  kind: message.received
steps:
  - action: message.send
    text: "Got it!"
`);
		expect(sendOnly.ok).toBe(true);
		if (sendOnly.ok) {
			expect(summarizeAutomation(sendOnly.config)).toContain('send message');
		}

		// message.schedule still requires either inMinutes or at.
		const missingTime = parseAutomationYaml(`
name: Missing schedule time
on:
  kind: message.received
steps:
  - action: message.schedule
    text: "When?"
`);
		expect(missingTime.ok).toBe(false);
	});

	it('catches invalid CEL expressions in when.expr and step.if at parse time', () => {
		const badWhen = `
name: Bad when
on:
  kind: message.received
when:
  expr: "person.tier ==="
steps:
  - action: task.create
    taskType: reply
    title: "Hi"
`;
		const res1 = parseAutomationYaml(badWhen);
		expect(res1.ok).toBe(false);
		if (!res1.ok) expect(res1.error).toContain('when.expr');

		const badStep = `
name: Bad step if
on:
  kind: message.received
steps:
  - action: stop
    if: "steps.decide.needs_reply >="
`;
		const res2 = parseAutomationYaml(badStep);
		expect(res2.ok).toBe(false);
		if (!res2.ok) expect(res2.error).toContain('steps[0].if');
	});

	it('rejects invalid cron schedules and computes next run in the home time zone', () => {
		const badCron = `
name: Bad cron
on:
  kind: schedule.cron
  cron: "not a cron"
steps:
  - action: task.close
`;
		const res = parseAutomationYaml(badCron);
		expect(res.ok).toBe(false);
		if (!res.ok) expect(res.error).toContain('on.cron');

		const good = parseAutomationYaml(AUTOMATION_BLUEPRINTS[0].yaml);
		expect(good.ok).toBe(true);
		if (good.ok) {
			const next = nextScheduledRun(good.config, new Date('2026-12-15T12:00:00Z'));
			expect(next).toBeInstanceOf(Date);
			expect(next!.getTime()).toBeGreaterThan(Date.parse('2026-12-15T12:00:00Z'));
		}
	});
});

describe('CEL evaluation & Mustache plain-text rendering', () => {
	it('evaluates nested step thresholds, arrays, and optional presence checks safely', () => {
		const ctx = {
			person: { tier: 'Inner circle', labels: ['family', 'boston'] },
			steps: {
				decide: { needs_reply: 0.82, how_soon: { now: 0.65, day: 0.25, week: 0.1 } }
			}
		};
		expect(evaluateCondition('person.tier in ["Inner circle", "Close"]', ctx)).toBe(true);
		expect(
			evaluateCondition('steps.decide.needs_reply >= 0.7 && steps.decide.how_soon.now >= 0.5', ctx)
		).toBe(true);
		expect(evaluateCondition('has(steps.draft) && size(steps.draft.text) > 0', ctx)).toBe(false);
		expect(evaluateValue('steps.decide.needs_reply * 100', ctx)).toBeCloseTo(82);
	});

	it('renders plain text without HTML-escaping apostrophes or quotes', () => {
		const out = renderTemplate("Hi {{person.firstName}}, how's {{topic}}?", {
			person: { firstName: "O'Connor" },
			topic: 'R&D "launch"'
		});
		expect(out).toBe('Hi O\'Connor, how\'s R&D "launch"?');
	});
});

/**
 * YAML parser, validator, formatter, and cron next-run helper for Yapiba automations.
 * Uses `yaml` (`eemeli/yaml`) for exact line/column error reporting and comment-friendly formatting.
 */
import { Cron } from 'croner';
import { parse, stringify, YAMLParseError } from 'yaml';
import { timeZone } from '../general.ts';
import { checkCelSyntax, checkCronPattern } from './expressions.ts';
import {
	automationConfigSchema,
	cronOfTrigger,
	triggersOf,
	type AutomationConfig,
	type AutomationStep
} from './schema.ts';

export type ParseResult =
	| { ok: true; config: AutomationConfig }
	| { ok: false; error: string; line?: number; col?: number };

function validateStepExpressions(steps: AutomationStep[], path: string): string | null {
	for (let i = 0; i < steps.length; i++) {
		const step = steps[i];
		const at = `${path}[${i}]`;
		if (step.if) {
			const err = checkCelSyntax(step.if);
			if (err) return `${at}.if: ${err}`;
		}
		if (step.action === 'branch') {
			for (let c = 0; c < step.cases.length; c++) {
				const kase = step.cases[c];
				const err = checkCelSyntax(kase.if);
				if (err) return `${at}.cases[${c}].if: ${err}`;
				const nested = validateStepExpressions(kase.steps, `${at}.cases[${c}].steps`);
				if (nested) return nested;
			}
			if (step.else) {
				const nested = validateStepExpressions(step.else, `${at}.else`);
				if (nested) return nested;
			}
		}
	}
	return null;
}

/**
 * Parses and validates raw YAML text (also accepts valid JSON, since JSON is a subset of YAML 1.2).
 * Checks:
 * 1. YAML syntax (with exact line:col)
 * 2. Zod schema structure
 * 3. Cron patterns in the home time zone
 * 4. CEL syntax in `when.expr` and every step `if` / `branch` condition
 */
export function parseAutomationYaml(raw: string): ParseResult {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, error: 'Automation YAML is empty.' };

	let parsed: unknown;
	try {
		parsed = parse(raw);
	} catch (err) {
		if (err instanceof YAMLParseError) {
			const pos = err.linePos?.[0];
			const where = pos ? ` (line ${pos.line}, col ${pos.col})` : '';
			const headline = err.message.split('\n')[0] ?? 'check syntax';
			return {
				ok: false,
				error: `Invalid YAML${where}: ${headline}`,
				line: pos?.line,
				col: pos?.col
			};
		}
		return {
			ok: false,
			error: `Invalid YAML: ${err instanceof Error ? err.message : 'check syntax'}`
		};
	}

	const checked = automationConfigSchema.safeParse(parsed);
	if (!checked.success) {
		const first = checked.error.issues[0];
		const path = first.path.length ? `${first.path.join('.')}: ` : '';
		return { ok: false, error: `${path}${first.message}` };
	}

	const config = checked.data;

	for (const trigger of triggersOf(config)) {
		const cron = cronOfTrigger(trigger);
		if (cron) {
			const cronErr = checkCronPattern(cron);
			if (cronErr) return { ok: false, error: `on.cron: ${cronErr}` };
		}
	}

	if (config.when.expr) {
		const exprErr = checkCelSyntax(config.when.expr);
		if (exprErr) return { ok: false, error: `when.expr: ${exprErr}` };
	}

	const stepErr = validateStepExpressions(config.steps, 'steps');
	if (stepErr) return { ok: false, error: stepErr };

	return { ok: true, config };
}

/** Formats an AutomationConfig as clean 2-space indented YAML. */
export function formatAutomationYaml(config: AutomationConfig): string {
	return stringify(config, { indent: 2, lineWidth: 100 });
}

/** Computes the next scheduled Date for a rule's cron triggers in the home time zone, or null if event-only. */
export function nextScheduledRun(config: AutomationConfig, now = new Date()): Date | null {
	let earliest: Date | null = null;
	for (const trigger of triggersOf(config)) {
		const cron = cronOfTrigger(trigger);
		if (!cron) continue;
		try {
			const job = new Cron(cron, { timezone: timeZone(), paused: true });
			const next = job.nextRun(now);
			job.stop();
			if (next && (!earliest || next < earliest)) earliest = next;
		} catch {
			// Invalid cron patterns are caught by parseAutomationYaml.
		}
	}
	return earliest;
}

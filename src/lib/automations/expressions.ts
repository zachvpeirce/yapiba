/**
 * Safe expression evaluation (Google CEL via `@marcbachmann/cel-js`), logic-less templating
 * (`mustache`), and cron pattern validation (`croner`). Pure — runs identically in browser and Node.
 */
import { Environment } from '@marcbachmann/cel-js';
import { CronPattern } from 'croner';
import Mustache from 'mustache';
import { timeZone } from '../general.ts';

const celEnv = new Environment({
	unlistedVariablesAreDyn: true,
	enableOptionalTypes: true
});

// Ergonomic mixed int/double arithmetic so YAML authors can write `steps.decide.needs_reply * 100`
// without having to remember CEL's strict `100.0` double-literal rule.
for (const [op, fn] of [
	['+', (a: number, b: number) => a + b],
	['-', (a: number, b: number) => a - b],
	['*', (a: number, b: number) => a * b],
	['/', (a: number, b: number) => a / b]
] as const) {
	celEnv.registerOperator(`double ${op} int`, (a: number, b: bigint) => fn(a, Number(b)));
	celEnv.registerOperator(`int ${op} double`, (a: bigint, b: number) => fn(Number(a), b));
}

/** Validates CEL syntax without evaluating. Returns an error message or null when valid. */
export function checkCelSyntax(expression: string): string | null {
	try {
		celEnv.parse(expression);
		return null;
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Invalid expression';
		return message.split('\n')[0] ?? 'Invalid expression';
	}
}

/** Evaluates a CEL expression and coerces to boolean. Throws on syntax or evaluation error. */
export function evaluateCondition(expression: string, context: Record<string, unknown>): boolean {
	const value = celEnv.evaluate(expression, context);
	return Boolean(value);
}

/** Evaluates a CEL expression and returns its value (converting BigInt to Number when safe). */
export function evaluateValue(expression: string, context: Record<string, unknown>): unknown {
	const value = celEnv.evaluate(expression, context);
	return typeof value === 'bigint' ? Number(value) : value;
}

/**
 * Renders a Mustache template into plain text (no HTML entity escaping; Svelte `<RichText>`
 * renders text safely). Logic-less so untrusted template values can never execute code.
 */
export function renderTemplate(template: string, context: Record<string, unknown>): string {
	if (!template.includes('{{')) return template;
	return Mustache.render(template, context, undefined, {
		escape: (val) => (val === null || val === undefined ? '' : String(val))
	});
}

/** Validates a cron expression in the home time zone. Returns error message or null. */
export function checkCronPattern(pattern: string): string | null {
	try {
		new CronPattern(pattern, timeZone());
		return null;
	} catch (err) {
		return err instanceof Error ? err.message : 'Invalid cron schedule';
	}
}

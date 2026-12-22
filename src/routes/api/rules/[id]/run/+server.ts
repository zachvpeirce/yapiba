import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { parseAutomationYaml } from '#lib/automations/index.ts';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { executeRuleSweep } from '#lib/server/automations/executor.ts';
import { getRule } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const rule = await getRule(db, who.ownerId, event.params.id);
	if (!rule) error(404, 'Rule not found.');

	const checked = parseAutomationYaml(rule.yaml);
	if (!checked.ok) error(400, checked.error);

	const results = await executeRuleSweep(db, who.ownerId, rule.id, checked.config, {
		dryRun: false
	});
	await audit(db, {
		who,
		action: 'rule.manual_run',
		target: rule.id,
		result: 'ok',
		detail: { matched: results.length }
	});
	return json({ results });
};

import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { parseAutomationYaml } from '#lib/automations/index.ts';
import { requireOwner } from '#lib/server/access.ts';
import { executeRuleSweep } from '#lib/server/automations/executor.ts';
import { getRule } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

const bodySchema = z.object({
	/** Optional unsaved YAML from the inline editor to preview before saving. */
	yaml: z.string().min(1).max(30_000).optional(),
	executeAgents: z.boolean().default(false),
	onlyTargetId: z.string().min(1).max(200).optional()
});

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsedBody = bodySchema.safeParse(await event.request.json().catch(() => ({})));
	if (!parsedBody.success) error(400, 'Invalid test request.');
	const db = await getDb(dev);

	let yaml = parsedBody.data.yaml;
	if (!yaml) {
		const rule = await getRule(db, who.ownerId, event.params.id);
		if (!rule) error(404, 'Rule not found.');
		yaml = rule.yaml;
	}

	const checked = parseAutomationYaml(yaml);
	if (!checked.ok) error(400, checked.error);

	const matches = await executeRuleSweep(db, who.ownerId, event.params.id, checked.config, {
		dryRun: true,
		executeAgentsInDryRun: parsedBody.data.executeAgents,
		onlyTargetId: parsedBody.data.onlyTargetId
	});
	return json({ matches });
};

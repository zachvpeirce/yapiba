import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { reloadAutomationSchedule } from '#lib/server/automations/scheduler.ts';
import {
	createRule,
	listRules,
	RuleError,
	seedSampleRules
} from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	if (process.env.YAP_SAMPLE) await seedSampleRules(db, who.ownerId);
	return json({ rules: await listRules(db, who.ownerId) });
};

const createBody = z.object({
	yaml: z.string().min(1).max(30_000),
	enabled: z.boolean().optional(),
	id: z.string().min(1).max(100).optional()
});

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = createBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid rule request.');
	const db = await getDb(dev);
	try {
		const rule = await createRule(db, who.ownerId, parsed.data);
		await reloadAutomationSchedule();
		await audit(db, { who, action: 'rule.create', target: rule.id, result: 'ok' });
		return json({ rule }, { status: 201 });
	} catch (err) {
		if (err instanceof RuleError) error(400, err.message);
		throw err;
	}
};

import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { reloadAutomationSchedule } from '#lib/server/automations/scheduler.ts';
import { getRule, removeRule, RuleError, updateRule } from '#lib/server/automations/store.ts';
import { getDb } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const rule = await getRule(await getDb(dev), who.ownerId, event.params.id);
	if (!rule) error(404, 'Rule not found.');
	return json({ rule });
};

const patchBody = z.object({
	yaml: z.string().min(1).max(30_000).optional(),
	enabled: z.boolean().optional(),
	sortOrder: z.number().int().min(0).max(10_000).optional()
});

export const PATCH: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = patchBody.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid rule update.');
	const db = await getDb(dev);
	try {
		const rule = await updateRule(db, who.ownerId, event.params.id, parsed.data);
		if (!rule) error(404, 'Rule not found.');
		await reloadAutomationSchedule();
		await audit(db, { who, action: 'rule.update', target: rule.id, result: 'ok' });
		return json({ rule });
	} catch (err) {
		if (err instanceof RuleError) error(400, err.message);
		throw err;
	}
};

export const DELETE: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const ok = await removeRule(db, who.ownerId, event.params.id);
	if (!ok) error(404, 'Rule not found.');
	await reloadAutomationSchedule();
	await audit(db, { who, action: 'rule.delete', target: event.params.id, result: 'ok' });
	return json({ ok: true });
};

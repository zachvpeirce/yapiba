import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { reloadAutomationSchedule } from '#lib/server/automations/scheduler.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	applySettingsChange,
	SettingsError,
	settingsChangeSchema
} from '#lib/server/settingsChange.ts';
import { TierError } from '#lib/server/tiers.ts';
import type { RequestHandler } from './$types';

/** The owner's tap on Apply, or its Undo. */
export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = settingsChangeSchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'That proposal can no longer be applied.');
	const db = await getDb(dev);
	try {
		const { changed, undo, reschedule } = await applySettingsChange(db, who.ownerId, parsed.data);
		await audit(db, {
			who,
			action: 'settings.update',
			result: 'ok',
			detail: { changed: changed.join(', ') }
		});
		if (reschedule) await reloadAutomationSchedule();
		return json({ undo });
	} catch (err) {
		if (err instanceof SettingsError || err instanceof TierError) error(400, err.message);
		throw err;
	}
};

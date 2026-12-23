import { dev } from '$app/env';
import { fail } from '@sveltejs/kit';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { reloadAutomationSchedule } from '#lib/server/automations/scheduler.ts';
import { BackupError, importBackup } from '#lib/server/backup.ts';
import { getDb } from '#lib/server/db/index.ts';
import { GeneralError, saveGeneral } from '#lib/server/general.ts';
import type { Actions } from './$types';

/** A form sends words. An empty one puts the setting back to its default. */
const SWITCHES = ['calmCounts', 'scheduleJitter', 'syncReadStatus'];

function read(name: string, value: string): unknown {
	if (!value) return null;
	if (SWITCHES.includes(name)) return value === 'true';
	return value;
}

export const actions: Actions = {
	save: async (event) => {
		const who = requireOwner(event);
		// Each control sends only itself, so what was never chosen keeps following its default.
		const change = Object.fromEntries(
			[...(await event.request.formData())].map(([name, value]) => [
				name,
				read(name, String(value))
			])
		);
		const db = await getDb(dev);
		try {
			await saveGeneral(db, who.ownerId, change);
		} catch (err) {
			if (err instanceof GeneralError) return fail(400, { problem: err.message });
			throw err;
		}
		await audit(db, { who, action: 'general.save', result: 'ok' });
		// Scheduled rules keep the zone they were started with.
		if ('timeZone' in change) await reloadAutomationSchedule();
		return { saved: true };
	},
	restore: async (event) => {
		const who = requireOwner(event);
		const file = (await event.request.formData()).get('backup');
		if (!(file instanceof File) || !file.size) {
			return fail(400, { restoreProblem: 'Choose a backup file first.' });
		}
		const db = await getDb(dev);
		try {
			const restored = await importBackup(db, who.ownerId, await file.text());
			await audit(db, {
				who,
				action: 'backup.import',
				result: 'ok',
				detail: { people: restored.people.added, tasks: restored.tasks.added }
			});
			await reloadAutomationSchedule();
			return { restored };
		} catch (err) {
			if (err instanceof BackupError) return fail(400, { restoreProblem: err.message });
			throw err;
		}
	}
};

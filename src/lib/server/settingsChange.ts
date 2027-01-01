/**
 * The everyday settings an MCP agent may see or change: tiers, notification preferences and some
 * general preferences. `settings:write` and the owner's tap on Apply both come through here.
 * A setting not named in these schemas stays the owner's (`docs/MCP.md` lists them all).
 */
import { z } from 'zod';
import { isCountry, isTimeZone, START_SCREENS } from '../general.ts';
import { tierSettingsSchema, type TierSettings } from '../tiers.ts';
import type { Db } from './db/index.ts';
import { readGeneral, saveGeneral, storedGeneral } from './general.ts';
import { devices, prefsSchema, setPrefs } from './push.ts';
import { loadTiers, saveTiers } from './tiers.ts';

export class SettingsError extends Error {}

export const GENERAL_KEYS = [
	'timeZone',
	'phoneCountry',
	'calmCounts',
	'startScreen',
	'scheduleJitter'
] as const;

/** Null puts a setting back to its default. */
const general = z.strictObject({
	timeZone: z.string().max(100).refine(isTimeZone, 'That is not a time zone.').nullable(),
	phoneCountry: z.string().refine(isCountry, 'That is not a country code.').nullable(),
	calmCounts: z.boolean().nullable(),
	startScreen: z.enum(START_SCREENS).nullable(),
	scheduleJitter: z.boolean().nullable()
});

export const settingsShape = {
	general: general.partial().optional(),
	/** The whole list, as the tier editor saves it. `moves` says where renamed tiers' people go. */
	tiers: z
		.strictObject({
			...tierSettingsSchema.shape,
			moves: z.record(z.string().max(40), z.string().max(40)).optional()
		})
		.optional(),
	notifications: z
		.array(
			z.strictObject({
				deviceId: z.string().min(1).max(64),
				prefs: z.strictObject(prefsSchema.shape).partial()
			})
		)
		.max(10)
		.optional()
};
export const settingsChangeSchema = z.strictObject(settingsShape);
export type SettingsChange = z.infer<typeof settingsChangeSchema>;

/** Every setting an agent may see, as it is now. */
export async function readSettings(db: Db, ownerId: string) {
	const now = await readGeneral(db, ownerId);
	return {
		general: Object.fromEntries(GENERAL_KEYS.map((k) => [k, now[k] ?? null])),
		tiers: await loadTiers(db, ownerId),
		// Never a push address or key.
		notifications: (await devices(db, ownerId)).map((d) => ({
			deviceId: d.id,
			name: d.name,
			prefs: d.prefs
		}))
	};
}

/** Checks a change without making it, and says which settings it names. */
export async function checkSettingsChange(
	db: Db,
	ownerId: string,
	change: SettingsChange
): Promise<string[]> {
	const changed = Object.keys(change.general ?? {}).map((k) => `general.${k}`);
	if (change.tiers) {
		const { moves = {}, ...settings } = change.tiers;
		const parsed = tierSettingsSchema.safeParse(settings);
		if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message);
		const names = new Set(parsed.data.tiers.map((t) => t.name));
		for (const to of Object.values(moves))
			if (!names.has(to)) throw new SettingsError(`There is no tier called ${to}.`);
		for (const t of (await loadTiers(db, ownerId)).tiers)
			if (!names.has(t.name) && !moves[t.name])
				throw new SettingsError(`Say in moves where the people in ${t.name} go.`);
		changed.push('tiers');
	}
	if (change.notifications?.length) {
		const known = new Set((await devices(db, ownerId)).map((d) => d.id));
		for (const { deviceId, prefs } of change.notifications) {
			if (!known.has(deviceId)) throw new SettingsError('There is no such device.');
			changed.push(...Object.keys(prefs).map((k) => `notifications.${k}`));
		}
	}
	if (!changed.length) throw new SettingsError('Nothing to change.');
	return [...new Set(changed)];
}

export async function applySettingsChange(db: Db, ownerId: string, change: SettingsChange) {
	const changed = await checkSettingsChange(db, ownerId, change);
	const undo: SettingsChange = {};
	let changedRules = 0;

	// Tiers first: the one part that can still be refused while saving.
	if (change.tiers) {
		const { moves = {}, ...settings } = change.tiers;
		const before: TierSettings = await loadTiers(db, ownerId);
		changedRules = (await saveTiers(db, ownerId, settings, moves)).changedRules;
		// People moved between tiers cannot be sorted back, so there is no Undo for that. A tier
		// that was only added goes again, with anyone put in it since.
		if (!Object.keys(moves).length) {
			const old = new Set(before.tiers.map((t) => t.name));
			const added = settings.tiers.filter((t) => !old.has(t.name)).map((t) => t.name);
			undo.tiers = {
				...before,
				...(added.length && { moves: Object.fromEntries(added.map((n) => [n, before.added])) })
			};
		}
	}
	if (change.general) {
		const stored: Record<string, unknown> = await storedGeneral(db, ownerId);
		undo.general = Object.fromEntries(
			Object.keys(change.general).map((k) => [k, stored[k] ?? null])
		);
		await saveGeneral(db, ownerId, change.general);
	}
	if (change.notifications?.length) {
		const had = new Map((await devices(db, ownerId)).map((d) => [d.id, d.prefs]));
		undo.notifications = [];
		for (const { deviceId, prefs } of change.notifications) {
			const before = had.get(deviceId)!;
			undo.notifications.push({ deviceId, prefs: before });
			await setPrefs(db, ownerId, deviceId, { ...before, ...prefs });
		}
	}
	return {
		changed,
		undo: Object.keys(undo).length ? undo : undefined,
		/** Scheduled rules hold the time zone and YAML they were started with. */
		reschedule: changedRules > 0 || !!change.general?.timeZone
	};
}

/**
 * Storing the general settings (`general.ts`). Only what the owner chose is stored, so a default
 * such as TZ still applies to the rest.
 */
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	defaultGeneral,
	isCountry,
	isTimeZone,
	setGeneral,
	START_SCREENS,
	type General
} from '../general.ts';
import type { Db } from './db/index.ts';
import { generalSetting } from './db/schema.ts';

export class GeneralError extends Error {}

const FIELDS = {
	timeZone: z.string().max(100).refine(isTimeZone, 'That is not a time zone.'),
	phoneCountry: z.string().refine(isCountry, 'That is not a country code.'),
	calmCounts: z.boolean(),
	startScreen: z.enum(START_SCREENS),
	scheduleJitter: z.boolean(),
	syncReadStatus: z.boolean()
};

/** Null puts a setting back to its default. */
export type GeneralChange = { [K in keyof General]?: General[K] | null };

/** What is stored, each field checked on its own, so one bad value does not lose the rest. */
export function chosen(data: unknown): Partial<General> {
	const out: Record<string, unknown> = {};
	for (const [key, schema] of Object.entries(FIELDS)) {
		const parsed = schema.safeParse((data as Record<string, unknown> | null)?.[key]);
		if (parsed.success) out[key] = parsed.data;
	}
	return out;
}

/** Only what the owner chose, without the defaults. */
export async function storedGeneral(db: Db, ownerId: string): Promise<Partial<General>> {
	const [row] = await db.select().from(generalSetting).where(eq(generalSetting.ownerId, ownerId));
	return chosen(row?.data);
}

export async function readGeneral(db: Db, ownerId: string): Promise<General> {
	return { ...defaultGeneral(), ...(await storedGeneral(db, ownerId)) };
}

/**
 * Puts the stored settings in force. Called as the database opens, so before any timer or page
 * reads them. One copy has one owner, so there is at most one row.
 */
export async function loadGeneral(db: Db): Promise<void> {
	const [row] = await db.select().from(generalSetting).limit(1);
	setGeneral({ ...defaultGeneral(), ...chosen(row?.data) });
}

/** Stores a change, puts the result in force, and returns it. */
export async function saveGeneral(db: Db, ownerId: string, change: unknown): Promise<General> {
	const parsed = z
		.strictObject(
			Object.fromEntries(Object.entries(FIELDS).map(([k, s]) => [k, s.nullable().optional()]))
		)
		.safeParse(change);
	if (!parsed.success) throw new GeneralError(parsed.error.issues[0].message);

	const merged: Record<string, unknown> = { ...(await storedGeneral(db, ownerId)) };
	for (const [key, value] of Object.entries(parsed.data)) {
		if (value === null) delete merged[key];
		else if (value !== undefined) merged[key] = value;
	}
	await db
		.insert(generalSetting)
		.values({ ownerId, data: merged })
		.onConflictDoUpdate({
			target: generalSetting.ownerId,
			set: { data: merged, updatedAt: sql`now()` }
		});
	const next = { ...defaultGeneral(), ...chosen(merged) };
	setGeneral(next);
	return next;
}

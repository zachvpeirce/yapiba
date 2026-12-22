import type { Db } from '../db/index.ts';
import { storedGeneral } from '../general.ts';
import { isTimeZone } from '../../general.ts';
import type { SetupStep } from './index.ts';

/**
 * Time zone and phone country. Done once either is chosen, or the server was given a time zone:
 * the defaults work, so it can be skipped.
 */
export async function step(db: Db, ownerId: string): Promise<SetupStep> {
	const chosen = await storedGeneral(db, ownerId);
	const given = !!process.env.TZ && isTimeZone(process.env.TZ);
	return {
		id: 'general',
		title: 'Time and place',
		done: given || !!chosen.timeZone || !!chosen.phoneCountry,
		href: '/settings/general',
		optional: true
	};
}

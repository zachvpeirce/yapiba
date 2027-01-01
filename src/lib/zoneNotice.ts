/** Whether to say that this device is in another time zone than the one in Settings. Pure. */
import { isTimeZone } from './general.ts';

/** What a clock in the zone reads at that moment. */
const wallClock = (zone: string, now: Date) =>
	new Intl.DateTimeFormat('en-US', {
		timeZone: zone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric'
	}).format(now);

/**
 * `kept` is the device zone for which the owner chose to keep the setting. It holds until the
 * device is in any other zone. Zones are compared by what their clocks read, so two names for one
 * zone never count as different.
 */
export function zoneNotice(
	device: string,
	setting: string,
	kept: string | null,
	now: Date
): { show: boolean; kept: string | null } {
	const still = kept === device ? kept : null;
	const show = !still && isTimeZone(device) && wallClock(device, now) !== wallClock(setting, now);
	return { show, kept: still };
}

/** "America/Argentina/Buenos_Aires" is said as "Buenos Aires". */
export const zoneCity = (zone: string): string => zone.split('/').at(-1)!.replaceAll('_', ' ');

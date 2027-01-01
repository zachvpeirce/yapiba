/**
 * The owner's general settings, readable on the server and on screens. One copy of the app has one
 * owner, so the settings in force are held here: `server/general.ts` stores them and puts them in
 * force on the server, and screens get them with the first page data.
 */

export const START_SCREENS = ['tasks', 'messages'] as const;

export type General = {
	/** IANA name. Default: TZ, else UTC; setup offers the browser's zone. */
	timeZone: string;
	/** ISO 3166 code. Unset: no country is assumed. */
	phoneCountry?: string;
	/** True: no totals on lists except while searching or filtering. */
	calmCounts: boolean;
	startScreen: (typeof START_SCREENS)[number];
	/** Scheduled messages go 1 to 3 minutes off the picked time. */
	scheduleJitter: boolean;
	/** True: chats you read or mark here are marked the same way at the message source. */
	syncReadStatus: boolean;
};

export function isTimeZone(name: string): boolean {
	// Newer engines also take offsets such as "+05:00", which have no clock changes.
	if (!/^[A-Za-z]/.test(name)) return false;
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: name });
		return true;
	} catch {
		return false;
	}
}

export function isCountry(code: string): boolean {
	if (!/^[A-Z]{2}$/.test(code) || code === 'ZZ') return false;
	return new Intl.DisplayNames('en', { type: 'region', fallback: 'none' }).of(code) !== undefined;
}

/** What applies until the owner chooses. Screens have no TZ: theirs comes with the page data. */
export function defaultGeneral(): General {
	const tz = typeof process === 'undefined' ? undefined : process.env.TZ;
	return {
		timeZone: tz && isTimeZone(tz) ? tz : 'UTC',
		calmCounts: true,
		startScreen: 'tasks',
		scheduleJitter: true,
		syncReadStatus: false
	};
}

// On globalThis, so a dev-server reload of this module keeps what was loaded.
const held = globalThis as { yapGeneral?: General };

let watcher: { read: () => void; zoneChanged: () => void } | undefined;

/** Lets screens redraw their dates when the zone changes while they are open. */
export function watchZone(next: typeof watcher): void {
	watcher = next;
}

export const general = (): General => {
	watcher?.read();
	return (held.yapGeneral ??= defaultGeneral());
};

export function setGeneral(next: General): void {
	const before = held.yapGeneral?.timeZone;
	held.yapGeneral = { ...next };
	if (before !== next.timeZone) watcher?.zoneChanged();
}

/** The time zone everything is shown and reckoned in. */
export const timeZone = (): string => general().timeZone;

/** A date formatter in the zone in force when it is used, made once for each zone. */
export function zonedFormat(
	locales: string | undefined,
	options: Intl.DateTimeFormatOptions
): () => Intl.DateTimeFormat {
	const made = new Map<string, Intl.DateTimeFormat>();
	return () => {
		const zone = timeZone();
		let format = made.get(zone);
		if (!format) {
			format = new Intl.DateTimeFormat(locales, { ...options, timeZone: zone });
			made.set(zone, format);
		}
		return format;
	};
}

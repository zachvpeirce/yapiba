/**
 * Pure rules for incoming message alerts: quiet hours (home time zone), scope filtering,
 * new-message detection, and tab title formatting.
 */
import type { InboxRow } from './inbox.ts';
import { zonedFormat } from './general.ts';
import type { Person } from './types.ts';

export type AlertScope = 'priority' | 'direct' | 'all';
export type AlertTone = 'gentle' | 'chime' | 'pop';
export type TabStyle = 'dot' | 'count';

export type AlertPrefs = {
	sound: boolean;
	soundTone: AlertTone;
	browser: boolean;
	tabTitle: boolean;
	tabStyle: TabStyle;
	showPreview: boolean;
	scope: AlertScope;
	includeUnlinked: boolean;
	quietHours: boolean;
	/** HH:MM in the home time zone. */
	quietStart: string;
	quietEnd: string;
	/** Which other things notify a device while Yapiba is closed. Quiet hours hold them back. */
	unsentMessages: boolean;
	dueTasks: boolean;
	snoozes: boolean;
	birthdays: boolean;
};

export const REMINDER_KINDS = ['unsentMessages', 'dueTasks', 'snoozes', 'birthdays'] as const;
export type ReminderKind = (typeof REMINDER_KINDS)[number];

/** The choices a subscribed device keeps on the server, for notifying while the app is closed. */
export type DevicePrefs = Pick<
	AlertPrefs,
	| 'scope'
	| 'includeUnlinked'
	| 'quietHours'
	| 'quietStart'
	| 'quietEnd'
	| 'showPreview'
	| ReminderKind
>;

export const devicePrefs = (p: AlertPrefs): DevicePrefs => ({
	scope: p.scope,
	includeUnlinked: p.includeUnlinked,
	quietHours: p.quietHours,
	quietStart: p.quietStart,
	quietEnd: p.quietEnd,
	showPreview: p.showPreview,
	unsentMessages: p.unsentMessages,
	dueTasks: p.dueTasks,
	snoozes: p.snoozes,
	birthdays: p.birthdays
});

export const DEFAULT_ALERT_PREFS: AlertPrefs = {
	sound: true,
	soundTone: 'gentle',
	browser: false,
	tabTitle: true,
	tabStyle: 'dot',
	showPreview: false,
	scope: 'direct',
	includeUnlinked: false,
	quietHours: true,
	quietStart: '22:00',
	quietEnd: '08:00',
	unsentMessages: true,
	dueTasks: true,
	snoozes: true,
	birthdays: true
};

/**
 * What was changed on the server since this screen last sent its choices, such as by an agent
 * with `settings:write`. The screen takes those on rather than writing its old ones back.
 */
export function changedElsewhere(
	server: Partial<DevicePrefs>,
	sent: Partial<DevicePrefs>
): Partial<DevicePrefs> {
	return Object.fromEntries(
		Object.entries(server).filter(([k, v]) => v !== sent[k as keyof DevicePrefs])
	);
}

function parseMinutes(hhmm: string): number | undefined {
	const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
	if (!m) return undefined;
	const h = Number(m[1]);
	const min = Number(m[2]);
	if (h > 23 || min > 59) return undefined;
	return h * 60 + min;
}

const HOME_TIME_FMT = zonedFormat('en-US', {
	hourCycle: 'h23',
	hour: 'numeric',
	minute: 'numeric'
});

function homeMinutes(at: Date): number {
	const parts = HOME_TIME_FMT().formatToParts(at);
	const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
	const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
	return h * 60 + m;
}

/** True when `now` falls inside the user's configured quiet hours. */
export function inQuietHours(
	prefs: Pick<AlertPrefs, 'quietHours' | 'quietStart' | 'quietEnd'>,
	now: Date
): boolean {
	if (!prefs.quietHours) return false;
	const start = parseMinutes(prefs.quietStart);
	const end = parseMinutes(prefs.quietEnd);
	if (start === undefined || end === undefined || start === end) return false;
	const cur = homeMinutes(now);
	return start < end ? cur >= start && cur < end : cur >= start || cur < end;
}

/** Whether a single newly arrived inbox row warrants an audible/desktop alert. */
export function shouldAlert(
	row: InboxRow,
	who: Person | undefined,
	prefs: AlertPrefs,
	now: Date,
	context: { openConversationId?: string; hidden: boolean }
): boolean {
	if (row.message.senderId === 'me' || row.message.deleted) return false;
	if (inQuietHours(prefs, now)) return false;
	if (row.conversation.id === context.openConversationId && !context.hidden) return false;
	if (row.conversation.noReplies || row.conversation.automated) return false;
	if (who?.noReplies || who?.doNotContact || who?.archivedAt) return false;

	const isGroup = row.conversation.kind === 'group';
	if (isGroup) return prefs.scope === 'all';

	if (!who && !prefs.includeUnlinked) return false;

	if (prefs.scope === 'priority') {
		// A rule marks priority (`conversation.flag`), and a message that asks for you soon is one.
		return !!row.conversation.priority || !!row.conversation.soon;
	}
	return true;
}

/**
 * Compares unread rows against the last-seen timestamp per conversation and returns only
 * rows with a genuinely newer incoming message from someone else.
 *
 * On the initial seed (`seeded: false`), records current watermarks silently so opening a tab
 * never replays old chimes. After seeding, both newer messages in already-unread chats (`at > prev`)
 * AND the first new message in a previously read chat (`prev === undefined && at >= startedAt`)
 * are flagged, while manually marking an older thread unread (`at < startedAt`) stays silent.
 */
const MAX_WATERMARKS = 200;

export function detectNewIncoming(
	rows: InboxRow[],
	watermarks: Record<string, number>,
	options: { seeded: boolean; startedAt: number }
): { freshRows: InboxRow[]; nextWatermarks: Record<string, number> } {
	const nextWatermarks = { ...watermarks };
	const freshRows: InboxRow[] = [];

	for (const row of rows) {
		const id = row.conversation.id;
		const at = row.message.at.getTime();
		const prev = watermarks[id];
		const isIncoming = row.message.senderId !== 'me' && !row.message.deleted;

		if (prev === undefined) {
			nextWatermarks[id] = at;
			if (options.seeded && isIncoming && at >= options.startedAt) {
				freshRows.push(row);
			}
		} else if (at > prev) {
			nextWatermarks[id] = at;
			if (options.seeded && isIncoming) {
				freshRows.push(row);
			}
		}
	}

	const entries = Object.entries(nextWatermarks);
	if (entries.length > MAX_WATERMARKS) {
		entries.sort((a, b) => b[1] - a[1]);
		return {
			freshRows,
			nextWatermarks: Object.fromEntries(entries.slice(0, MAX_WATERMARKS))
		};
	}

	return { freshRows, nextWatermarks };
}

/** Builds a clean, calm document title with optional unread dot or count. */
export function formatTabTitle(
	baseTitle: string,
	unreadCount: number,
	prefs: Pick<AlertPrefs, 'tabTitle' | 'tabStyle'>
): string {
	if (!prefs.tabTitle || unreadCount <= 0) return baseTitle;
	return prefs.tabStyle === 'count' ? `(${unreadCount}) ${baseTitle}` : `● ${baseTitle}`;
}

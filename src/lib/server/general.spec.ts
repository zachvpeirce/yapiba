import { afterEach, describe, expect, it, vi } from 'vitest';
import { general, setGeneral, defaultGeneral, timeZone } from '../general.ts';
import { inQuietHours } from '../alerts.ts';
import { nextScheduledRun, parseAutomationYaml } from '../automations/parser.ts';
import { dayKey, fromHomeInput, sendTime, snoozeTime, toHomeInput } from '../rules.ts';
import { openDb } from './db/index.ts';
import { generalSetting } from './db/schema.ts';
import { GeneralError, readGeneral, saveGeneral } from './general.ts';
import { ensureUser } from './records.ts';

const me = 'owner';

async function fresh() {
	const db = await openDb({});
	await ensureUser(db, { id: me, name: 'Owner', email: 'owner@example.com' });
	return db;
}

afterEach(() => {
	vi.unstubAllEnvs();
	setGeneral(defaultGeneral());
});

describe('the time zone', () => {
	// The same instant: late evening in one zone, the night before in the other.
	const now = new Date('2026-12-07T08:00:00Z');
	const quiet = { quietHours: true, quietStart: '22:00', quietEnd: '08:00' };
	const daily = parseAutomationYaml(`
name: Daily
on:
  kind: schedule.cron
  cron: "0 9 * * *"
steps:
  - action: task.close
`);

	it.each([
		[
			'Pacific/Auckland',
			'2026-12-07',
			'2026-12-07T19:00:00.000Z',
			'2026-12-07T20:00:00.000Z',
			false
		],
		['Pacific/Honolulu', '2026-12-06', '2026-12-07T18:00:00.000Z', '2026-12-07T19:00:00.000Z', true]
	])(
		'moves days, snooze, typed times, quiet hours and cron: %s',
		(zone, day, morning, run, hush) => {
			setGeneral({ ...defaultGeneral(), timeZone: zone });
			expect(dayKey(now)).toBe(day);
			expect(snoozeTime('tomorrow', now).toISOString()).toBe(morning);
			expect(fromHomeInput(toHomeInput(now))).toEqual(now);
			expect(inQuietHours(quiet, now)).toBe(hush);
			if (!daily.ok) throw new Error(daily.error);
			expect(nextScheduledRun(daily.config, now)?.toISOString()).toBe(run);
		}
	);

	it('wakes at 8am on the morning the clocks change', () => {
		setGeneral({ ...defaultGeneral(), timeZone: 'Pacific/Auckland' });
		// Clocks went forward at 2am on 27 September.
		const eve = new Date('2026-09-26T00:00:00Z');
		expect(snoozeTime('tomorrow', eve).toISOString()).toBe('2026-09-26T19:00:00.000Z');
	});
});

describe('scheduled send times', () => {
	it('keeps to the picked time when varying it is off', () => {
		const picked = new Date('2026-12-07T09:00:00Z');
		setGeneral({ ...defaultGeneral(), scheduleJitter: false });
		expect(sendTime(picked)).toEqual(picked);
		setGeneral(defaultGeneral());
		expect(sendTime(picked, 0.5)).not.toEqual(picked);
	});
});

describe('general settings', () => {
	it('starts from TZ, else UTC', async () => {
		const db = await fresh();
		vi.stubEnv('TZ', '');
		expect(await readGeneral(db, me)).toEqual({
			timeZone: 'UTC',
			calmCounts: true,
			startScreen: 'tasks',
			scheduleJitter: true,
			syncReadStatus: false
		});
		vi.stubEnv('TZ', 'Europe/Paris');
		expect((await readGeneral(db, me)).timeZone).toBe('Europe/Paris');
		vi.stubEnv('TZ', 'not a zone');
		expect((await readGeneral(db, me)).timeZone).toBe('UTC');
	});

	it('stores changes, puts them in force, and goes back to a default on null', async () => {
		const db = await fresh();
		vi.stubEnv('TZ', 'Europe/Paris');
		await saveGeneral(db, me, { timeZone: 'Asia/Tokyo', phoneCountry: 'JP', calmCounts: false });
		await saveGeneral(db, me, { startScreen: 'messages', scheduleJitter: false });
		expect(await readGeneral(db, me)).toEqual({
			timeZone: 'Asia/Tokyo',
			phoneCountry: 'JP',
			calmCounts: false,
			startScreen: 'messages',
			scheduleJitter: false,
			syncReadStatus: false
		});
		expect(timeZone()).toBe('Asia/Tokyo');

		await saveGeneral(db, me, { timeZone: null, phoneCountry: null });
		expect(general()).toMatchObject({ timeZone: 'Europe/Paris', startScreen: 'messages' });
		expect(general().phoneCountry).toBeUndefined();
	});

	it('refuses what it does not know, and keeps the good parts of a damaged row', async () => {
		const db = await fresh();
		for (const bad of [
			{ timeZone: 'Mars/Olympus' },
			{ timeZone: '+05:00' },
			{ phoneCountry: 'us' },
			{ phoneCountry: 'ZZ' },
			{ startScreen: 'people' },
			{ unknown: true }
		]) {
			await expect(saveGeneral(db, me, bad)).rejects.toThrow(GeneralError);
		}
		await db
			.insert(generalSetting)
			.values({ ownerId: me, data: { timeZone: 'nowhere', calmCounts: false } });
		expect(await readGeneral(db, me)).toMatchObject({ timeZone: 'UTC', calmCounts: false });
	});
});

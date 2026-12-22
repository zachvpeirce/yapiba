/**
 * Notifications about things other than new messages: a scheduled message that did not go, a task
 * due today, a snooze that ended, a birthday. Each minute it looks at what is true now and tells
 * each device what it has not heard yet, so nothing is lost to a restart, a push service that is
 * down, or quiet hours. Sent like any other push (`push.ts`). See docs/NOTIFICATIONS.md.
 */
import { and, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { DEFAULT_ALERT_PREFS, inQuietHours, type ReminderKind } from '../alerts.ts';
import { displayName } from '../contact.ts';
import { nextBirthday } from '../people.ts';
import { dayKey, fromHomeInput, isClosed, MORNING_HOUR, unarchived } from '../rules.ts';
import type { Person } from '../types.ts';
import type { Db } from './db/index.ts';
import { conversation, outbox, person, pushReminded, pushSubscription, task } from './db/schema.ts';
import { contactsOf, PASSED } from './outbox.ts';
import { chatPath, deliver, signedIn, subscriptions, type Device, type Send } from './push.ts';
import { taskSchema } from './records.ts';
import { isLeader } from './singleton.ts';

/** One thing worth telling about. `key` and `at` say whether a device has heard it. */
type Item = {
	kind: ReminderKind;
	key: string;
	at: Date;
	/** With previews off, nothing that names a person or a task. */
	title: string;
	body: string;
	plain: string;
	url: string;
};

const DAY = 24 * 3600_000;
/** How long a push service holds one about an unsent message for a device that is off. Others: a day. */
const UNSENT_TTL = 3 * 24 * 3600;
/** A snooze that ended longer ago than this is old news, such as after a long stop. */
const SNOOZE_FRESH = DAY;
/** Several of one kind at once become one notification. */
const GROUPED: Partial<Record<ReminderKind, { title: string; body: (n: number) => string }>> = {
	dueTasks: { title: 'Due today', body: (n) => `${n} tasks are due today` },
	snoozes: { title: 'Back on your list', body: (n) => `${n} tasks are back` },
	birthdays: { title: 'Birthdays today', body: (n) => `${n} birthdays today` }
};

/**
 * Scheduled messages that did not go, or may not have: held ones, and ones refused or never
 * confirmed after they were handed over. One you sent by tapping Send is not here.
 */
async function unsentItems(db: Db, ownerId: string, now: Date): Promise<Item[]> {
	const rows = await db
		.select()
		.from(outbox)
		.where(
			and(
				eq(outbox.ownerId, ownerId),
				or(
					eq(outbox.state, 'held'),
					and(
						inArray(outbox.state, ['failed', 'unknown']),
						isNotNull(outbox.wantedAt),
						eq(outbox.cleared, false),
						// Unlike a held one, an old one is history rather than something waiting.
						gt(outbox.updatedAt, new Date(now.getTime() - DAY))
					)
				)
			)
		);
	const items: Item[] = [];
	for (const row of rows) {
		if (row.problem === PASSED) continue;
		const [chat] = await db
			.select()
			.from(conversation)
			.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, row.conversationId)));
		const [who] = chat ? await contactsOf(db, ownerId, chat) : [];
		const name = who ? displayName(who) : chat?.title;
		const said = wording(row.state, name);
		items.push({
			kind: 'unsentMessages',
			key: `unsent:${row.id}`,
			at: row.updatedAt,
			title: said.title,
			// Our own words about why, never the message.
			body: `${said.lead} ${row.problem ?? ''}`.trim(),
			plain: said.plain,
			url: chat ? chatPath(chat, who) : '/tasks'
		});
	}
	return items;
}

function wording(state: string, name: string | null | undefined) {
	const one = name ? `Message to ${name}` : 'A scheduled message';
	if (state === 'unknown')
		return {
			title: `${one} may not have gone`,
			lead: 'Check the chat before sending it again.',
			plain: 'A scheduled message may not have gone. Check the chat before sending it again.'
		};
	if (state === 'failed')
		return {
			title: `${one} did not go`,
			lead: 'Not sent.',
			plain: 'A scheduled message did not go.'
		};
	return {
		title: name ? `${one} is waiting` : 'A scheduled message is waiting',
		lead: 'Not sent.',
		plain: 'A scheduled message was not sent. It waits for you.'
	};
}

async function ownerData(db: Db, ownerId: string) {
	const people = (await db.select().from(person).where(eq(person.ownerId, ownerId))).map(
		(row) => ({ ...(row.data as object), id: row.id }) as Person
	);
	const tasks = (await db.select().from(task).where(eq(task.ownerId, ownerId))).flatMap((row) => {
		const parsed = taskSchema.safeParse(row.data);
		return parsed.success ? [{ ...parsed.data, createdAt: row.createdAt }] : [];
	});
	return { people, tasks };
}

/** Everything that is true right now and worth telling about. */
export async function currentItems(db: Db, ownerId: string, now: Date): Promise<Item[]> {
	const { people, tasks } = await ownerData(db, ownerId);
	const today = dayKey(now);
	const morning = fromHomeInput(`${today}T${String(MORNING_HOUR).padStart(2, '0')}:00`)!;
	const items = await unsentItems(db, ownerId, now);

	const open = unarchived(tasks, people) as typeof tasks;
	for (const t of open) {
		if (isClosed(t) || t.assignee !== 'me') continue;
		const about = {
			body: t.title,
			url: `/tasks?task=${encodeURIComponent(t.id)}`
		};
		const woke = t.snoozedUntil;
		if (woke && woke > now) continue;
		if (woke && now.getTime() - woke.getTime() < SNOOZE_FRESH) {
			items.push({
				...about,
				kind: 'snoozes',
				key: `snooze:${t.id}`,
				at: woke,
				title: 'Back on your list',
				plain: 'A task is back on your list'
			});
		} else if (t.dueOn === today && now >= morning) {
			// One you typed in today, you know about.
			if ((t.source ?? 'manual') === 'manual' && t.createdAt > morning) continue;
			items.push({
				...about,
				kind: 'dueTasks',
				key: `due:${t.id}`,
				at: morning,
				title: 'Due today',
				plain: 'A task is due today'
			});
		}
	}

	if (now >= morning) {
		for (const who of people) {
			if (!who.birthday || who.archivedAt || who.doNotContact) continue;
			const { inDays, turns } = nextBirthday(who.birthday, now);
			if (inDays !== 0) continue;
			const name = displayName(who);
			items.push({
				kind: 'birthdays',
				key: `birthday:${who.id}`,
				at: morning,
				title: `${name}’s birthday`,
				body: turns ? `Turning ${turns} today. Say happy birthday?` : 'Say happy birthday?',
				plain: 'Someone has a birthday today',
				url: `/people/${encodeURIComponent(who.id)}`
			});
		}
	}
	return items;
}

/** The notifications for what one device has not heard: one each, or one for several of a kind. */
function notices(items: Item[], preview: boolean) {
	const kinds = Map.groupBy(items, (item) => item.kind);
	return [...kinds].flatMap(([kind, list]) => {
		const group = list.length > 1 ? GROUPED[kind] : undefined;
		if (!group) {
			return list.map((item) => ({
				items: [item],
				message: {
					title: preview ? item.title : 'Yapiba',
					body: preview ? item.body : item.plain,
					url: item.url,
					tag: `yap-${item.key}`,
					at: item.at.getTime(),
					...(kind === 'unsentMessages' && { keep: true })
				}
			}));
		}
		const names = list.map((item) => (kind === 'birthdays' ? item.title : item.body));
		return [
			{
				items: list,
				message: {
					title: group.title,
					body: preview ? names.join(', ').slice(0, 200) : group.body(list.length),
					url: kind === 'birthdays' ? '/people' : '/tasks',
					tag: `yap-${kind}-${list[0].key}`,
					at: Math.max(...list.map((item) => item.at.getTime()))
				}
			}
		];
	});
}

async function heard(db: Db, device: Device) {
	const rows = await db
		.select()
		.from(pushReminded)
		.where(and(eq(pushReminded.ownerId, device.ownerId), eq(pushReminded.deviceId, device.id)));
	return new Map(rows.map((row) => [row.key, row.at.getTime()]));
}

type Options = Send & { now?: Date; leader?: () => boolean };

export async function tickReminders(
	db: Db,
	{ now = new Date(), leader = isLeader, ...send }: Options = {}
) {
	if (process.env.YAP_SAMPLE || !leader()) return;
	const owners = await db.selectDistinct({ id: pushSubscription.ownerId }).from(pushSubscription);
	for (const { id: ownerId } of owners) {
		let items: Item[] | undefined;
		for (const device of await subscriptions(db, ownerId)) {
			const prefs = { ...DEFAULT_ALERT_PREFS, ...device.prefs };
			if (inQuietHours(prefs, now)) continue;
			if (!(await signedIn(db, device).catch(() => false))) continue;
			items ??= await currentItems(db, ownerId, now);
			const had = await heard(db, device);
			const due = items.filter(
				(item) =>
					prefs[item.kind] &&
					(had.get(item.key) ?? 0) < item.at.getTime() &&
					// A device set up this afternoon is not told about this morning. A message that did
					// not go still needs you.
					(item.kind === 'unsentMessages' || item.at >= device.createdAt)
			);
			for (const { items: told, message } of notices(due, prefs.showPreview)) {
				const ttl = told[0].kind === 'unsentMessages' ? UNSENT_TTL : DAY / 1000;
				// Not taken: it is tried again at the next look.
				if (!(await deliver(db, device, message, { ...send, ttl }))) break;
				await db
					.insert(pushReminded)
					.values(told.map(({ key, at }) => ({ ownerId, deviceId: device.id, key, at })))
					.onConflictDoUpdate({
						target: [pushReminded.ownerId, pushReminded.deviceId, pushReminded.key],
						set: { at: sql`excluded.at` }
					});
			}
		}
	}
}

const EVERY = 60_000;

// Kept on globalThis so a dev-server reload does not start a second timer.
const timers = globalThis as { yapReminderTimer?: ReturnType<typeof setTimeout> };

export function startReminders(db: () => Promise<Db>) {
	clearTimeout(timers.yapReminderTimer);
	if (process.env.YAP_SAMPLE) return;
	const turn = async () => {
		try {
			await tickReminders(await db());
		} catch (error) {
			// Never the message: only what kind of thing went wrong.
			console.error('Reminders:', error instanceof Error ? error.name : 'error');
		}
		// Set only once this turn is over, so two never run at once.
		timers.yapReminderTimer = setTimeout(turn, EVERY).unref();
	};
	timers.yapReminderTimer = setTimeout(turn, EVERY).unref();
}

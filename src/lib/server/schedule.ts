/**
 * The clock for scheduled messages: it lives in the app's own server, so a schedule survives
 * restarts but nothing goes while the app is not running. See docs/SCHEDULING.md.
 */
import { inArray } from 'drizzle-orm';
import { activeBackend } from './backend/active.ts';
import { readSoon } from './beeper/connection.ts';
import { reacts } from './beeper/ingest.ts';
import type { Db } from './db/index.ts';
import { outbox } from './db/schema.ts';
import { purgeFiles, refresh, runDue, senderFor, type TheirLatest } from './outbox.ts';

const EVERY = 5000;

function theirLatestFor(db: Db, ownerId: string): TheirLatest {
	return async (chatId) => {
		const backend = await activeBackend(db, ownerId);
		const reader =
			(await backend.reader(db, ownerId)) ?? (await backend.sendingReader?.(db, ownerId));
		if (!reader) throw new Error('Nothing to read with.');
		const { messages } = await reader.messages(chatId);
		const times = messages
			.filter((m) => !m.fromMe && !m.hidden && !reacts(m))
			.map((m) => m.at.getTime());
		return times.length ? new Date(Math.max(...times)) : undefined;
	};
}

export async function tickSchedule(db: Db, now = new Date()) {
	const owners = await db
		.selectDistinct({ id: outbox.ownerId })
		.from(outbox)
		.where(inArray(outbox.state, ['scheduled', 'sending']));
	for (const { id } of owners) {
		const beeper = await senderFor(db, id);
		// Read it back in seconds, so the list shows it as answered.
		if (await runDue(db, id, beeper, theirLatestFor(db, id), now)) readSoon();
		if (beeper) await refresh(db, id, beeper, now);
	}
	await purgeFiles(db, now);
}

// Kept on globalThis so a dev-server reload does not start a second timer.
const held = globalThis as {
	yapScheduleTimer?: ReturnType<typeof setTimeout>;
	yapScheduleTurn?: Promise<void>;
	yapScheduleStopped?: boolean;
};

export function startSchedule(db: () => Promise<Db>) {
	clearTimeout(held.yapScheduleTimer);
	held.yapScheduleStopped = false;
	if (process.env.YAP_SAMPLE) return;
	const turn = async () => {
		try {
			await tickSchedule(await db());
		} catch (error) {
			// Never the message: only what kind of thing went wrong.
			console.error('Scheduled messages:', error instanceof Error ? error.name : 'error');
		}
		// Set only once this turn is over, so two never run at once.
		if (!held.yapScheduleStopped) held.yapScheduleTimer = setTimeout(run, EVERY).unref();
	};
	const run = () => {
		held.yapScheduleTurn = turn();
	};
	held.yapScheduleTimer = setTimeout(run, EVERY).unref();
}

/**
 * For a stop: no new turn starts, and the one in progress is waited for, so a message is never
 * cut off half way. Gives up after `patience` ms, which is longer than a send is allowed to take.
 */
export async function stopSchedule(patience = 20_000) {
	held.yapScheduleStopped = true;
	clearTimeout(held.yapScheduleTimer);
	let giveUp: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		held.yapScheduleTurn,
		new Promise((done) => (giveUp = setTimeout(done, patience)))
	]);
	clearTimeout(giveUp);
}

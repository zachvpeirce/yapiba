/**
 * For monitoring, never for the container's probes: with one copy, "Beeper is down" must not
 * take the app offline, because the app is also where that is shown. `/healthz` is the probe.
 * Says only which parts are fine. Keep it off the internet at the reverse proxy.
 */
import { dev } from '$app/env';
import { sql } from 'drizzle-orm';
import { reach } from '#lib/server/beeper/address.ts';
import { beeperAddress, dbBeeperAddress } from '#lib/server/beeper/token.ts';
import { getDb } from '#lib/server/db/index.ts';
import { isLeader } from '#lib/server/singleton.ts';
import type { RequestHandler } from './$types';

/** Any answer at all means Beeper is up: it needs a token, so a 401 counts. */
async function beeperAnswers(address: () => string): Promise<boolean> {
	try {
		const at = address();
		if ((await reach(at)) !== 'ok') return false;
		await fetch(`${at}/v1/info`, { redirect: 'manual', signal: AbortSignal.timeout(3000) });
		return true;
	} catch {
		return false;
	}
}

export const GET: RequestHandler = async () => {
	const parts: Record<string, boolean> = { database: false, lock: isLeader() };
	let dbConnected = false;
	let stored: string | undefined;
	try {
		const db = await getDb(dev);
		await db.execute(sql`select 1`);
		parts.database = true;
		dbConnected = true;
		stored = await dbBeeperAddress(db);
	} catch {
		// Only the fact that it failed is shown, never why.
	}
	// Beeper is only expected where the app holds a DB token or an env token.
	if (dbConnected && stored) parts.beeper = await beeperAnswers(() => stored);
	else if (process.env.BEEPER_TOKEN) parts.beeper = await beeperAnswers(() => beeperAddress('env'));
	const ok = Object.values(parts).every(Boolean);
	return Response.json(parts, { status: ok ? 200 : 503 });
};

import { dev } from '$app/env';
import { general } from '#lib/general.ts';
import { can, modulesFor } from '#lib/server/access.ts';
import { knownChannels, pausedChannels } from '#lib/server/channels.ts';
import { isConfiguredFor } from '#lib/server/beeper/connection.ts';
import { readProblem } from '#lib/server/beeper/health.ts';
import { getDb } from '#lib/server/db/index.ts';
import { connectionOf } from '#lib/server/google/connection.ts';
import { listAgents } from '#lib/server/agents.ts';
import { listPendingDrafts } from '#lib/server/drafts.ts';
import { listLocalAgents } from '#lib/server/local-agents/store.ts';
import { lastContact, seedPractice } from '#lib/server/messages.ts';
import { liveBanner } from '#lib/server/live.ts';
import { canSend } from '#lib/server/outbox.ts';
import { load as loadRecords, save } from '#lib/server/records.ts';
import { loadTiers } from '#lib/server/tiers.ts';
import { getBuildInfo } from '#lib/server/version.ts';
import { sample } from '#lib/sample.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ locals }) => {
	const user = locals.user;
	if (!user) return { user: null, records: null, build: null };
	const build = getBuildInfo(dev);
	const shown = {
		name: user.name,
		local: user.local,
		isOwner: user.role === 'owner',
		modules: modulesFor(user.role),
		liveBanner: liveBanner(process.env)
	};
	if (!can(user, 'people') || !can(user, 'tasks')) return { user: shown, records: null, build };

	const db = await getDb(dev);
	let stored = await loadRecords(db, user.id);
	const google = !!(await connectionOf(db, user.id));

	// Practice data, only when asked for.
	const practice = process.env.YAP_SAMPLE ? sample() : undefined;
	if (practice && !stored.people.length) {
		await save(db, user.id, [
			...practice.people.map((record) => ({ kind: 'person' as const, version: 0, record })),
			...practice.tasks.map((record) => ({ kind: 'task' as const, version: 0, record }))
		]);
		stored = await loadRecords(db, user.id);
	}

	const messaging = can(user, 'messaging');
	if (practice && messaging) await seedPractice(db, user.id, practice);
	const configured = messaging && (await isConfiguredFor(db, user.id));
	const dbDrafts = messaging ? await listPendingDrafts(db, user.id) : [];
	// Who a task can be given to: local agents and agents added for MCP, owner only.
	const localAgents =
		user.role === 'owner'
			? [
					...(await listLocalAgents(db, user.id)).map((a) => ({
						id: a.slug,
						name: a.name,
						does: a.description || (a.kind === 'decision' ? 'Decision model' : 'Local prompt agent')
					})),
					...(await listAgents(db, user.id)).map((a) => ({
						id: a.id,
						name: a.enabled ? a.name : `${a.name} (off)`,
						does: 'Connected through MCP'
					})),
					...(practice ? [{ id: 'drafting', name: 'Drafting agent', does: 'Practice agent' }] : [])
				]
			: [];
	return {
		user: shown,
		build,
		general: general(),
		records: {
			...stored,
			tiers: await loadTiers(db, user.id),
			sample: !!practice,
			canSend: messaging && (await canSend(db, user.id)),
			live: configured,
			// Our own words, from the last read: shown as a quiet notice when messages stop coming.
			trouble: configured ? (await readProblem(db, user.id)).problem : undefined,
			paused: messaging ? [...(await pausedChannels(db, user.id))] : [],
			channels: messaging ? await knownChannels(db, user.id) : [],
			google,
			lastContact: messaging ? await lastContact(db, user.id) : {},
			drafts: dbDrafts.length ? dbDrafts : (messaging && practice?.drafts) || [],
			localAgents
		}
	};
};

import { dev } from '$app/env';
import { resolve } from '$app/paths';
import { error, fail, redirect } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { can, requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { reloadAutomationSchedule } from '#lib/server/automations/scheduler.ts';
import { load as loadRecords } from '#lib/server/records.ts';
import { loadTiers, saveTiers, TierError } from '#lib/server/tiers.ts';
import { getDb } from '#lib/server/db/index.ts';
import { googleConnection } from '#lib/server/db/schema.ts';
import {
	connectionOf,
	isConfigured,
	startSignIn,
	syncSoon,
	tryRun
} from '#lib/server/google/connection.ts';
import type { Report } from '#lib/server/google/sync.ts';
import { importVcards, NotAContactFile } from '#lib/server/vcard.ts';
import * as carddav from '#lib/server/carddav/connection.ts';
import { CardDavError } from '#lib/server/carddav/client.ts';
import { carddavConnection } from '#lib/server/db/schema.ts';
import type { Actions, PageServerLoad, RequestEvent } from './$types';

async function owner(locals: App.Locals) {
	const user = locals.user;
	if (!user || !can(user, 'people')) error(403, 'You do not have access to that.');
	const db = await getDb(dev);
	return { db, id: user.id, mine: eq(googleConnection.ownerId, user.id) };
}

// `resolve` gives a path relative to the page, so it is joined as a link would be.
const redirectUri = (url: URL) =>
	new URL(resolve('/api/google/callback'), url.origin + url.pathname).href;

export const load: PageServerLoad = async ({ locals, url }) => {
	const { db, id } = await owner(locals);
	const found = await connectionOf(db, id);
	let tiers = null;
	// Only the owner changes tiers.
	if (locals.user?.role === 'owner') {
		const used: Record<string, number> = {};
		for (const p of (await loadRecords(db, id)).people) used[p.tier] = (used[p.tier] ?? 0) + 1;
		tiers = { settings: await loadTiers(db, id), used };
	}
	const book = await carddav.connectionOf(db, id);
	return {
		tiers,
		// Never the password.
		carddav: book && {
			url: book.url,
			username: book.username,
			enabled: book.enabled,
			lastRunAt: book.lastRunAt,
			lastError: book.lastError,
			report: book.report as Report | null
		},
		configured: isConfigured(),
		sample: !!process.env.YAP_SAMPLE,
		redirectUri: redirectUri(url),
		// Never the tokens.
		connection: found && {
			enabled: found.enabled,
			lastRunAt: found.lastRunAt,
			lastError: found.lastError,
			report: found.report as Report | null
		}
	};
};

/** Reads the chosen file; with `preview`, only counts what importing it would do. */
async function vcard({ locals, request }: RequestEvent, preview: boolean) {
	const { db, id } = await owner(locals);
	if (process.env.YAP_SAMPLE) {
		return fail(400, { fileProblem: 'Importing is off while practice data is showing.' });
	}
	const form = await request.formData();
	const file = form.get('file');
	if (!(file instanceof File) || !file.size) {
		return fail(400, { fileProblem: 'Choose a .vcf file first.' });
	}
	const decisions: Record<string, string> = {};
	for (const [name, value] of form) {
		if (name.startsWith('same:')) decisions[name.slice(5)] = String(value);
	}
	try {
		const report = await importVcards(db, id, await file.text(), { preview, decisions });
		// So new people reach a connected address book without waiting for the timer.
		if (!preview) syncSoon(db, dev, id);
		return { file: { preview, report } };
	} catch (err) {
		if (err instanceof NotAContactFile) return fail(400, { fileProblem: err.message });
		throw err;
	}
}

export const actions: Actions = {
	carddavConnect: async ({ locals, request }) => {
		const { db, id } = await owner(locals);
		if (!carddav.isAvailable()) return fail(400);
		const form = await request.formData();
		const url = String(form.get('url') ?? '').trim();
		const username = String(form.get('username') ?? '').trim();
		const password = String(form.get('password') ?? '');
		if (!url || !username || !password) {
			return fail(400, { carddavProblem: 'Fill in the address, user name and password.' });
		}
		try {
			await carddav.connect(db, id, { url, username, password });
		} catch (err) {
			const known = err instanceof CardDavError || err instanceof carddav.CardDavSetupError;
			return fail(400, {
				carddavProblem: known ? err.message : 'That server could not be reached.'
			});
		}
		await carddav.tryRun(db, id, { preview: true });
	},
	carddavPreview: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await carddav.tryRun(db, id, { preview: true });
	},
	carddavStart: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await db
			.update(carddavConnection)
			.set({ enabled: true })
			.where(eq(carddavConnection.ownerId, id));
		await carddav.tryRun(db, id);
	},
	carddavSync: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await carddav.tryRun(db, id);
	},
	carddavAnswer: async ({ locals, request }) => {
		const { db, id } = await owner(locals);
		const form = await request.formData();
		const personId = String(form.get('personId') ?? '');
		const choice = String(form.get('choice') ?? '');
		if (!personId || !choice) return fail(400);
		await carddav.answer(db, id, personId, choice);
		const found = await carddav.connectionOf(db, id);
		await carddav.tryRun(db, id, { preview: !found?.enabled });
	},
	// Pairings are kept, so connecting the same book again does not copy anyone.
	carddavDisconnect: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await db.delete(carddavConnection).where(eq(carddavConnection.ownerId, id));
	},
	vcardPreview: (event) => vcard(event, true),
	vcardImport: (event) => vcard(event, false),
	saveTiers: async (event) => {
		const who = requireOwner(event);
		const db = await getDb(dev);
		let body: { settings?: unknown; moves?: Record<string, string> };
		try {
			body = JSON.parse(String((await event.request.formData()).get('payload')));
		} catch {
			return fail(400, { tierProblem: 'That did not arrive whole. Nothing was changed.' });
		}
		try {
			const saved = await saveTiers(db, who.ownerId, body.settings, body.moves ?? {});
			await audit(db, {
				who,
				action: 'tiers.save',
				result: 'ok',
				detail: { movedPeople: saved.movedPeople, changedRules: saved.changedRules }
			});
			// Scheduled rules hold the YAML they were started with.
			if (saved.changedRules) await reloadAutomationSchedule();
			return {
				tiersSaved: { movedPeople: saved.movedPeople, changedRules: saved.changedRules }
			};
		} catch (err) {
			if (err instanceof TierError) return fail(400, { tierProblem: err.message });
			throw err;
		}
	},
	connect: async ({ locals, url, cookies }) => {
		await owner(locals);
		if (!isConfigured()) return fail(400);
		const signIn = startSignIn(dev, redirectUri(url));
		cookies.set('google_signin', `${signIn.state}.${signIn.verifier}`, {
			path: '/',
			httpOnly: true,
			// Lax, so it is still sent when Google sends the browser back.
			sameSite: 'lax',
			secure: url.protocol === 'https:',
			maxAge: 600
		});
		redirect(303, signIn.url, { external: true });
	},
	preview: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await tryRun(db, dev, id, { preview: true });
	},
	start: async ({ locals }) => {
		const { db, id, mine } = await owner(locals);
		await db.update(googleConnection).set({ enabled: true }).where(mine);
		await tryRun(db, dev, id);
	},
	sync: async ({ locals }) => {
		const { db, id } = await owner(locals);
		await tryRun(db, dev, id);
	},
	answer: async ({ locals, request }: RequestEvent) => {
		const { db, id, mine } = await owner(locals);
		const form = await request.formData();
		const personId = String(form.get('personId') ?? '');
		const choice = String(form.get('choice') ?? '');
		const found = await connectionOf(db, id);
		if (!found || !personId || !choice) return fail(400);
		await db
			.update(googleConnection)
			.set({ decisions: { ...found.decisions, [personId]: choice } })
			.where(mine);
		await tryRun(db, dev, id, { preview: !found.enabled });
	},
	// Contacts already linked stay linked, so connecting again does not copy anyone.
	disconnect: async ({ locals }) => {
		const { db, mine } = await owner(locals);
		await db.delete(googleConnection).where(mine);
	}
};

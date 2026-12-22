/**
 * Owner only: the bridges and signing them in. What is typed here goes to the bridge and is
 * never stored, logged or echoed back.
 */
import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { readSoon } from '#lib/server/beeper/connection.ts';
import { getDb } from '#lib/server/db/index.ts';
import { matrixConnection } from '#lib/server/matrix/connection.ts';
import { SignInError, signIn } from '#lib/server/matrix/provision.ts';
import type { RequestHandler } from './$types';

const id = z.string().min(1).max(200);
const asked = z.discriminatedUnion('action', [
	z.object({ action: z.literal('start'), network: id, flow: id }),
	z.object({
		action: z.literal('step'),
		network: id,
		process: id,
		step: id,
		type: z.enum(['display_and_wait', 'user_input', 'cookies']),
		txn: z.string().max(200),
		fields: z.record(id, z.string().max(20_000)).default({})
	}),
	z.object({ action: z.literal('cancel'), network: id, process: id }),
	z.object({ action: z.literal('signOut'), network: id, login: id })
]);

const connected = async (ownerId: string) =>
	(await matrixConnection(await getDb(dev), ownerId).catch(() => undefined))?.config;

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const config = await connected(who.ownerId);
	if (!config) {
		return json({ state: process.env.YAP_SAMPLE ? 'sample' : 'off', bridges: [] });
	}
	const bridges = config.secret ? await signIn(config).status() : [];
	return json({ state: bridges.length ? 'on' : 'no-bridges', bridges });
};

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = asked.safeParse(await event.request.json().catch(() => undefined));
	if (!parsed.success) error(400, 'That was not understood.');
	const config = await connected(who.ownerId);
	if (!config) error(409, 'Matrix is not set up here.');
	const bridges = signIn(config);
	const body = parsed.data;
	const record = async (action: string) =>
		audit(await getDb(dev), { who, action, target: body.network, result: 'ok' });

	try {
		if (body.action === 'start') return json(await bridges.start(body.network, body.flow));
		if (body.action === 'step') {
			const step = await bridges.submit(body.network, body, body.fields, event.request.signal);
			if (step.type === 'complete') {
				await record('matrix.signin');
				readSoon();
			}
			return json(step);
		}
		if (body.action === 'cancel') await bridges.cancel(body.network, body.process);
		else {
			await bridges.signOut(body.network, body.login);
			await record('matrix.signout');
		}
		return json({ done: true });
	} catch (caught) {
		if (!(caught instanceof SignInError)) throw caught;
		return json({ problem: caught.message }, { status: 502 });
	}
};

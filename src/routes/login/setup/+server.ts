/** The first-run owner screen of a password install. Closed once any user exists. */
import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	bootstrapOwner,
	createOwner,
	firstRunOpen,
	isSetupCode,
	ownerUserId,
	PASSWORD_LENGTH,
	setupCode
} from '#lib/server/owner.ts';
import type { RequestHandler } from './$types';

const body = z.object({
	code: z.string().max(100),
	name: z.string().trim().min(1).max(100),
	email: z.email().max(200),
	password: z.string().min(PASSWORD_LENGTH.min).max(PASSWORD_LENGTH.max)
});

export const GET: RequestHandler = async () => {
	const db = await getDb(dev);
	// The sign-in page asks here before drawing, so a bootstrap password takes effect first.
	// `fresh`: the account was made just now, so signing in goes on to the setup wizard.
	const fresh = await bootstrapOwner(db);
	const needed = await firstRunOpen(db);
	// Printed when somebody is at the screen that asks for it.
	if (needed) setupCode();
	return json({ needed, fresh });
};

export const POST: RequestHandler = async ({ request }) => {
	const db = await getDb(dev);
	await bootstrapOwner(db);
	if (!(await firstRunOpen(db))) error(409, 'This Yapiba already has an owner.');
	const parsed = body.safeParse(await request.json().catch(() => null));
	if (!parsed.success)
		error(400, `Fill in every field. A password has at least ${PASSWORD_LENGTH.min} characters.`);
	if (!isSetupCode(parsed.data.code))
		error(403, 'That setup code is not right. It is in the server log.');
	if (!(await createOwner(db, parsed.data))) error(409, 'This Yapiba already has an owner.');
	const id = (await ownerUserId(db))!;
	await audit(db, {
		who: { kind: 'user', id, ownerId: id, role: 'owner' },
		action: 'owner.created',
		result: 'ok'
	}).catch(() => {});
	return json({ ok: true });
};

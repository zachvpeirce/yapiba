/**
 * First-run owner claim confirmation endpoints.
 *
 * Only active when NO owner exists yet (no `OWNER_SUB`, no `owner_claim`, no verified owner user)
 * and the caller presents the HttpOnly claim cookie issued after a refused unverified sign-in
 * whose email matched `OWNER_EMAIL`.
 */
import { dev } from '$app/env';
import { json } from '@sveltejs/kit';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import { oidcSettings } from '#lib/server/oidc.ts';
import {
	cancelPendingOwnerClaim,
	confirmOwnerClaim,
	OWNER_CLAIM_COOKIE,
	readPendingOwnerClaim
} from '#lib/server/owner.ts';
import type { RequestHandler } from './$types';

const clearCookie = (cookies: Parameters<RequestHandler>[0]['cookies']) => {
	cookies.delete(OWNER_CLAIM_COOKIE, { path: '/' });
};

export const GET: RequestHandler = async ({ cookies }) => {
	const token = cookies.get(OWNER_CLAIM_COOKIE);
	if (!token) return json({ claim: null });
	const db = await getDb(dev);
	const pending = await readPendingOwnerClaim(db, token, process.env);
	if (!pending) {
		clearCookie(cookies);
		return json({ claim: null });
	}
	const settings = oidcSettings(process.env);
	return json({
		claim: {
			email: pending.email,
			name: pending.name,
			sub: pending.sub,
			providerName: settings.ok ? settings.oidc.name : pending.providerId
		}
	});
};

export const POST: RequestHandler = async ({ cookies }) => {
	const token = cookies.get(OWNER_CLAIM_COOKIE);
	const db = await getDb(dev);
	const result = await confirmOwnerClaim(db, token, process.env);
	clearCookie(cookies);
	if (!result.ok) {
		const status = result.reason === 'already_claimed' ? 409 : 400;
		const message =
			result.reason === 'already_claimed'
				? 'An owner has already been claimed for this Yapiba.'
				: 'This owner confirmation has expired or is no longer valid. Sign in again.';
		return json({ ok: false, reason: result.reason, message }, { status });
	}
	await audit(db, {
		who: { kind: 'user', id: result.sub, ownerId: result.sub, role: 'owner' },
		action: 'owner.claimed',
		result: 'ok'
	}).catch(() => {});
	return json({ ok: true });
};

export const DELETE: RequestHandler = async ({ cookies }) => {
	const token = cookies.get(OWNER_CLAIM_COOKIE);
	if (token) {
		const db = await getDb(dev);
		await cancelPendingOwnerClaim(db, token);
	}
	clearCookie(cookies);
	return json({ ok: true });
};

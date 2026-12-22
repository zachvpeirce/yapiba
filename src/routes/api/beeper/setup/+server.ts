/**
 * Owner-only API for headless Beeper Server setup, verification, connected accounts, and the
 * explicit UI sending switch.
 *
 * The Beeper access token, emailed login code, and recovery key are NEVER logged or included
 * in any response or error from this endpoint.
 */
import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { activeBackend } from '#lib/server/backend/active.ts';
import { beeper } from '#lib/server/backend/beeper.ts';
import { BeeperError } from '#lib/server/beeper/api.ts';
import { connectAddress, tryAddress } from '#lib/server/beeper/connect.ts';
import type { AccountHealth } from '#lib/server/backend/index.ts';
import { refreshIngest } from '#lib/server/beeper/connection.ts';
import {
	beeperSetupClient,
	SetupError,
	type SetupErrorCode,
	type SetupPhase,
	type VerificationView
} from '#lib/server/beeper/setup.ts';
import {
	beeperAddress,
	beeperTokenStatus,
	clearBeeperToken,
	resolveReadToken,
	saveBeeperAccounts,
	saveBeeperToken,
	setBeeperSendEnabled,
	type ResolvedBeeperToken
} from '#lib/server/beeper/token.ts';
import { getDb, type Db } from '#lib/server/db/index.ts';
import type { RequestHandler } from './$types';

const PENDING_TTL = 15 * 60_000;
const pendingLogins = new Map<string, { request?: string; at: number }>();

function pendingFor(ownerId: string) {
	const entry = pendingLogins.get(ownerId);
	if (!entry) return undefined;
	if (Date.now() - entry.at > PENDING_TTL) {
		pendingLogins.delete(ownerId);
		return undefined;
	}
	return entry;
}

export type BeeperSetupPayload = {
	sample: boolean;
	phase: SetupPhase | 'sample';
	tokenSource: 'db' | 'env' | 'none';
	tokenMissing: boolean;
	sendEnabled: boolean;
	canToggleSend: boolean;
	e2eeVerified: boolean;
	hasRecoveryKey: boolean;
	verifications: VerificationView[];
	accounts: AccountHealth[];
	/** Messages come from another source, so there is nothing of Beeper's to show. */
	elsewhere?: boolean;
	/** Where Beeper is, when it was typed in Settings. */
	address?: string;
};

/** Verification requests that are over, though Beeper Server may still list them. */
const droppedVerifications = new Set<string>();

/** A token stored with its own address is never tried anywhere else. */
const setupClient = (resolved?: ResolvedBeeperToken) =>
	beeperSetupClient(
		beeperAddress('setup'),
		resolved?.own ? undefined : resolved?.token,
		undefined,
		droppedVerifications
	);

async function buildStatus(db: Db, ownerId: string): Promise<BeeperSetupPayload> {
	if (process.env.YAP_SAMPLE) {
		return {
			sample: true,
			phase: 'sample',
			tokenSource: 'none',
			tokenMissing: false,
			sendEnabled: false,
			canToggleSend: false,
			e2eeVerified: false,
			hasRecoveryKey: false,
			verifications: [],
			accounts: []
		};
	}

	if ((await activeBackend(db, ownerId)).id !== 'beeper') {
		return {
			sample: false,
			phase: 'down',
			tokenSource: 'none',
			tokenMissing: false,
			sendEnabled: false,
			canToggleSend: false,
			e2eeVerified: false,
			hasRecoveryKey: false,
			verifications: [],
			accounts: [],
			elsewhere: true
		};
	}

	const status = await beeperTokenStatus(db, ownerId);
	const resolved = await resolveReadToken(db, ownerId).catch(() => undefined);
	const hasPending = !!pendingFor(ownerId);

	let phase: SetupPhase = 'down';
	let e2eeVerified = false;
	let hasRecoveryKey = true;
	let verifications: VerificationView[] = [];
	let accounts: AccountHealth[] = [];

	try {
		if (resolved?.own) {
			// That Beeper is signed in already, or it could not have made the token.
			phase = 'ready';
			e2eeVerified = true;
		} else {
			const state = await setupClient(resolved).status(hasPending);
			phase = state.phase;
			e2eeVerified = state.e2eeVerified;
			hasRecoveryKey = state.hasRecoveryKey;
			verifications = state.verifications;
		}
	} catch (caught) {
		if (caught instanceof SetupError && caught.code === 'down') {
			phase = 'down';
		} else if (status.source === 'env') {
			// Legacy Beeper Desktop does not expose `/v1/app/setup`; fall back to checking accounts.
			phase = 'ready';
			e2eeVerified = true;
		} else {
			phase = 'down';
		}
	}

	if (phase === 'ready' && status.source !== 'none') {
		const reader = await beeper.reader(db, ownerId).catch(() => undefined);
		// Accounts may still be coming up right after verification; the list is then empty.
		const found = (await reader?.health())?.accounts ?? [];
		accounts = found.map(({ status: _, ...account }) => account);
		if (status.source === 'db' && found.length) {
			await saveBeeperAccounts(
				db,
				ownerId,
				found.map(({ accountId, network, channel, status }) => ({
					accountId,
					network,
					channel,
					...(status && { status })
				}))
			);
		}
	}

	return {
		sample: false,
		phase,
		tokenSource: status.source,
		tokenMissing: phase === 'ready' && status.source === 'none',
		sendEnabled: status.sendEnabled,
		canToggleSend: status.canToggleSend,
		e2eeVerified,
		hasRecoveryKey,
		verifications,
		accounts,
		...(resolved?.own && { address: resolved.address })
	};
}

const id = z.string().trim().min(1).max(200);
const address = z.string().trim().min(1).max(300);
const token = z.string().trim().min(1).max(2000);

const bodySchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('sendCode'), email: z.string().trim().email().max(320) }),
	z.object({ action: z.literal('verifyCode'), code: z.string().trim().min(1).max(64) }),
	z.object({ action: z.literal('resetEmail') }),
	z.object({ action: z.literal('startVerification') }),
	z.object({ action: z.literal('acceptVerification'), id }),
	z.object({ action: z.literal('startSas'), id }),
	z.object({ action: z.literal('confirmSas'), id }),
	z.object({ action: z.literal('cancelVerification'), id }),
	z.object({ action: z.literal('recoveryKey'), recoveryKey: z.string().trim().min(1).max(500) }),
	z.object({ action: z.literal('setSending'), enabled: z.boolean() }),
	z.object({ action: z.literal('disconnect') }),
	z.object({ action: z.literal('test'), address, token }),
	z.object({ action: z.literal('connect'), address, token })
]);

function httpStatusFor(code: SetupErrorCode): number {
	switch (code) {
		case 'down':
			return 503;
		case 'wrong_code':
		case 'wrong_recovery_key':
		case 'bad_request':
			return 400;
		case 'expired_code':
			return 410;
		case 'verification_cancelled':
		case 'verification_gone':
			return 409;
		case 'no_token':
		case 'server_error':
			return 502;
	}
}

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	return json(await buildStatus(db, who.ownerId));
};

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const isJson = event.request.headers.get('content-type')?.startsWith('application/json');
	if (!isJson) error(403, 'Not from this app.');
	if (process.env.YAP_SAMPLE) {
		return json(
			{ error: 'sample', message: 'Beeper setup is off while practice data is showing.' },
			{ status: 409 }
		);
	}

	const parsed = bodySchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Not understood.');
	const asked = parsed.data;
	const db = await getDb(dev);
	const resolved = await resolveReadToken(db, who.ownerId).catch(() => undefined);
	try {
		// Inside: an unusable BEEPER_URL is said in words, not as a server error.
		const client = setupClient(resolved);
		if (asked.action === 'test') {
			const { shown } = await tryAddress(asked.address, asked.token);
			return json({ networks: [...new Set(shown.map((a) => a.channel))] });
		} else if (asked.action === 'connect') {
			await connectAddress(db, who.ownerId, asked.address, asked.token);
			pendingLogins.delete(who.ownerId);
			refreshIngest();
			await audit(db, { who, action: 'beeper.setup.connected', result: 'ok' });
		} else if (asked.action === 'sendCode') {
			const { request } = await client.sendEmailCode(asked.email);
			pendingLogins.set(who.ownerId, { request, at: Date.now() });
			await audit(db, { who, action: 'beeper.setup.email', result: 'ok' });
		} else if (asked.action === 'resetEmail') {
			pendingLogins.delete(who.ownerId);
		} else if (asked.action === 'verifyCode') {
			const pending = pendingFor(who.ownerId);
			const { accessToken } = await client.submitCode(asked.code, pending?.request);
			await saveBeeperToken(db, who.ownerId, accessToken);
			pendingLogins.delete(who.ownerId);
			await audit(db, { who, action: 'beeper.setup.connected', result: 'ok' });
			const next = await buildStatus(db, who.ownerId);
			if (next.phase === 'ready') refreshIngest();
			return json(next);
		} else if (asked.action === 'startVerification') {
			await client.startVerification();
			await audit(db, { who, action: 'beeper.setup.verify_start', result: 'ok' });
		} else if (asked.action === 'acceptVerification') {
			await client.acceptVerification(asked.id);
		} else if (asked.action === 'startSas') {
			await client.startSas(asked.id);
		} else if (asked.action === 'confirmSas') {
			await client.confirmSas(asked.id);
			await audit(db, { who, action: 'beeper.setup.verify_confirm', result: 'ok' });
			const next = await buildStatus(db, who.ownerId);
			if (next.phase === 'ready') refreshIngest();
			return json(next);
		} else if (asked.action === 'cancelVerification') {
			await client.cancelVerification(asked.id);
			await audit(db, { who, action: 'beeper.setup.verify_cancel', result: 'ok' });
		} else if (asked.action === 'recoveryKey') {
			await client.submitRecoveryKey(asked.recoveryKey);
			await audit(db, { who, action: 'beeper.setup.recovery_key', result: 'ok' });
			const next = await buildStatus(db, who.ownerId);
			if (next.phase === 'ready') refreshIngest();
			return json(next);
		} else if (asked.action === 'setSending') {
			const updated = await setBeeperSendEnabled(db, who.ownerId, asked.enabled);
			if (!updated) {
				return json(
					{
						error: 'bad_request',
						message: 'Connect Beeper in Settings first to toggle sending here.'
					},
					{ status: 400 }
				);
			}
			await audit(db, {
				who,
				action: 'beeper.sending.toggle',
				result: 'ok',
				detail: { enabled: asked.enabled }
			});
		} else if (asked.action === 'disconnect') {
			await clearBeeperToken(db, who.ownerId);
			pendingLogins.delete(who.ownerId);
			refreshIngest();
			await audit(db, { who, action: 'beeper.setup.disconnected', result: 'ok' });
		}

		return json(await buildStatus(db, who.ownerId));
	} catch (caught) {
		// Our own words only, never the token or what was answered.
		if (caught instanceof BeeperError) {
			return json({ error: 'bad_request', message: caught.message }, { status: 400 });
		}
		if (caught instanceof SetupError) {
			await audit(db, {
				who,
				action: `beeper.setup.${asked.action}`,
				result: 'failed'
			}).catch(() => {});
			return json(
				{ error: caught.code, message: caught.message },
				{ status: httpStatusFor(caught.code) }
			);
		}
		console.error('Beeper setup:', caught instanceof Error ? caught.name : 'error');
		return json(
			{ error: 'server_error', message: 'Something went wrong talking to Beeper Server.' },
			{ status: 500 }
		);
	}
};

/**
 * Who the owner is. Nobody else may sign in.
 *
 * With a password (no provider set) it is the account made on the first-run screen, or by
 * `npm run auth:reset`, named in `owner_claim`. `OWNER_SUB` and `OWNER_EMAIL` are not used.
 *
 * With a provider the owner is:
 * 1. The account named by `OWNER_SUB` (explicit env override), or
 * 2. The account id (`sub`) stored in `owner_claim` via first-run owner claim, or
 * 3. The account that first signed in with `OWNER_EMAIL` and a verified address.
 *
 * Email is unique here and account linking is off, so no other account can ever take that
 * person's place, even one that later has the same email at the provider.
 *
 * First-run owner claim trade-off (TOFU — trust on first use):
 * Some OIDC providers (such as Authentik 2025.10+'s stock `email` scope) report
 * `email_verified: false`. When NO owner exists yet (no `OWNER_SUB`, no `owner_claim`, and no
 * verified owner user row) and a sign-in matches `OWNER_EMAIL` with `email_verified: false`,
 * Yapiba refuses immediate sign-in and offers a one-time confirm screen showing that
 * account's details. Confirming stores its provider account id (`sub`) in `owner_claim`,
 * permanently closing the claim window. This trusts that the first person able to sign in at
 * the configured provider with `OWNER_EMAIL` is the real owner; for untrusted or open-signup
 * providers, set `OWNER_SUB` up front or return verified emails from the provider instead.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import { z } from 'zod';
import { and, eq, getTableColumns, is, lt, ne, sql } from 'drizzle-orm';
import { PgTable, type PgColumn } from 'drizzle-orm/pg-core';
import type { Role } from './access.ts';
import type { Db } from './db/index.ts';
import * as schema from './db/schema.ts';
import { account, ownerClaim, pendingOwnerClaim, session, user } from './db/schema.ts';
import { oidcSettings, usesProvider } from './oidc.ts';

type Env = Record<string, string | undefined>;
type Who = { id: string; email: string; emailVerified?: boolean };

export const OWNER_CLAIM_COOKIE = 'yap_owner_claim';
export const OWNER_CLAIM_TTL_MS = 10 * 60_000;
const OWNER_ROW_ID = 'owner';

const same = (a: string, b: string | undefined) =>
	!!b && a.trim().toLowerCase() === b.trim().toLowerCase();
/** Better Auth's name for its own email and password accounts. */
const PASSWORD = 'credential';
export const PASSWORD_LENGTH = { min: 12, max: 128 } as const;

const providerOf = (env: Env) => {
	if (!usesProvider(env)) return PASSWORD;
	const settings = oidcSettings(env);
	return settings.ok ? settings.oidc.id : 'oidc';
};
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** The pinned owner `sub`: `OWNER_SUB` env wins over a DB first-run claim. */
export async function pinnedOwnerSub(db: Db, env: Env = process.env): Promise<string | undefined> {
	const fromEnv = env.OWNER_SUB?.trim();
	if (fromEnv && usesProvider(env)) return fromEnv;
	const [row] = await db
		.select({ sub: ownerClaim.sub })
		.from(ownerClaim)
		.where(and(eq(ownerClaim.id, OWNER_ROW_ID), eq(ownerClaim.providerId, providerOf(env))));
	return row?.sub;
}

/** True if ownership is already settled (env `OWNER_SUB`, DB claim, or a verified owner user). */
export async function hasExistingOwner(db: Db, env: Env = process.env): Promise<boolean> {
	if (env.OWNER_SUB?.trim()) return true;
	const [claimed] = await db
		.select({ id: ownerClaim.id })
		.from(ownerClaim)
		.where(eq(ownerClaim.id, OWNER_ROW_ID))
		.limit(1);
	if (claimed) return true;
	const email = env.OWNER_EMAIL?.trim().toLowerCase();
	if (!email) return false;
	const [verified] = await db
		.select({ id: user.id })
		.from(user)
		.where(and(sql`lower(${user.email}) = ${email}`, eq(user.emailVerified, true)))
		.limit(1);
	return !!verified;
}

export async function roleOf(db: Db, who: Who, env: Env = process.env): Promise<Role | undefined> {
	const sub = await pinnedOwnerSub(db, env);
	if (sub) {
		const [row] = await db
			.select({ id: account.id })
			.from(account)
			.where(
				and(
					eq(account.userId, who.id),
					eq(account.providerId, providerOf(env)),
					eq(account.accountId, sub)
				)
			);
		return row ? 'owner' : undefined;
	}
	// A password account is the owner's only by being claimed, never by its email.
	if (!usesProvider(env)) return undefined;
	return same(who.email, env.OWNER_EMAIL) && who.emailVerified === true ? 'owner' : undefined;
}

/** The owner's user id, for what the server does on its own (reading messages). */
export async function ownerUserId(db: Db, env: Env = process.env): Promise<string | undefined> {
	const sub = await pinnedOwnerSub(db, env);
	if (sub) {
		const [row] = await db
			.select({ id: account.userId })
			.from(account)
			.where(and(eq(account.providerId, providerOf(env)), eq(account.accountId, sub)));
		return row?.id;
	}
	const email = env.OWNER_EMAIL?.trim().toLowerCase();
	if (!email || !usesProvider(env)) return undefined;
	const [row] = await db
		.select({ id: user.id })
		.from(user)
		.where(and(sql`lower(${user.email}) = ${email}`, eq(user.emailVerified, true)));
	return row?.id;
}

export type Admission =
	| { ok: true }
	| {
			ok: false;
			reason: 'not_invited' | 'email_not_verified' | 'owned_by_another';
	  };

const told = new Set<string>();

/**
 * Asked with what the provider says about a person, before anything is written. Only the
 * owner gets in, and a refused sign-in leaves nothing behind (no user row), so it cannot get in
 * the owner's way later.
 */
export async function admit(
	db: Db,
	profile: { sub: string; email: string; emailVerified: boolean },
	env: Env = process.env
): Promise<Admission> {
	const pinned = await pinnedOwnerSub(db, env);
	if (pinned) {
		if (profile.sub === pinned) {
			return (await freeEmail(db, profile.email, pinned, env))
				? { ok: true }
				: { ok: false, reason: 'owned_by_another' };
		}
	} else if (same(profile.email, env.OWNER_EMAIL)) {
		if (profile.emailVerified) return { ok: true };
		if (!told.has(profile.sub)) {
			told.add(profile.sub);
			console.warn(
				`Sign-in refused: the provider reports the owner's email as not verified. If this is you, confirm the first-run claim screen or set OWNER_SUB=${profile.sub} (or make the provider send a verified email), then sign in again.`
			);
		}
		return { ok: false, reason: 'email_not_verified' };
	}
	return { ok: false, reason: 'not_invited' };
}

export type PendingOwnerClaimView = {
	providerId: string;
	sub: string;
	email: string;
	name: string;
	expiresAt: Date;
};

/**
 * Records a short-lived pending first-run owner claim for a refused unverified sign-in whose
 * email matches `OWNER_EMAIL`. Returns the raw cookie token (only its SHA-256 hash is stored).
 */
export async function createPendingOwnerClaim(
	db: Db,
	profile: { providerId?: string; sub: string; email: string; name?: string },
	env: Env = process.env,
	now = new Date()
): Promise<string | undefined> {
	if (!profile.sub.trim() || !same(profile.email, env.OWNER_EMAIL)) return undefined;
	if (await hasExistingOwner(db, env)) return undefined;
	await db.delete(pendingOwnerClaim).where(lt(pendingOwnerClaim.expiresAt, now));
	const token = randomBytes(32).toString('base64url');
	await db.insert(pendingOwnerClaim).values({
		tokenHash: hashToken(token),
		providerId: profile.providerId ?? providerOf(env),
		sub: profile.sub.trim(),
		email: profile.email.trim(),
		name: (profile.name ?? '').trim().slice(0, 200),
		expiresAt: new Date(now.getTime() + OWNER_CLAIM_TTL_MS),
		createdAt: now
	});
	return token;
}

/** Reads an active, still-eligible pending claim for the confirm screen. */
export async function readPendingOwnerClaim(
	db: Db,
	token: string | undefined,
	env: Env = process.env,
	now = new Date()
): Promise<PendingOwnerClaimView | undefined> {
	if (!token) return undefined;
	if (await hasExistingOwner(db, env)) return undefined;
	const [row] = await db
		.select()
		.from(pendingOwnerClaim)
		.where(eq(pendingOwnerClaim.tokenHash, hashToken(token)));
	if (!row) return undefined;
	if (row.expiresAt <= now) return undefined;
	if (row.providerId !== providerOf(env)) return undefined;
	if (!same(row.email, env.OWNER_EMAIL)) return undefined;
	return {
		providerId: row.providerId,
		sub: row.sub,
		email: row.email,
		name: row.name,
		expiresAt: row.expiresAt
	};
}

export type ConfirmClaimResult =
	{ ok: true; sub: string; email: string } | { ok: false; reason: 'already_claimed' | 'invalid' };

/**
 * Confirms a pending first-run owner claim and stores its `sub` in `owner_claim`.
 * Closes the claim window permanently; any second attempt fails with `already_claimed`.
 */
export async function confirmOwnerClaim(
	db: Db,
	token: string | undefined,
	env: Env = process.env,
	now = new Date()
): Promise<ConfirmClaimResult> {
	if (await hasExistingOwner(db, env)) return { ok: false, reason: 'already_claimed' };
	const pending = await readPendingOwnerClaim(db, token, env, now);
	if (!pending) return { ok: false, reason: 'invalid' };

	const inserted = await db
		.insert(ownerClaim)
		.values({
			id: OWNER_ROW_ID,
			providerId: pending.providerId,
			sub: pending.sub,
			email: pending.email,
			claimedAt: now
		})
		.onConflictDoNothing()
		.returning({ sub: ownerClaim.sub });

	// Delete all pending claims once any claim succeeds (or collides with an existing claim).
	await db.delete(pendingOwnerClaim);

	if (!inserted.length) return { ok: false, reason: 'already_claimed' };
	return { ok: true, sub: pending.sub, email: pending.email };
}

/** Discards a pending claim when the owner clicks Cancel. */
export async function cancelPendingOwnerClaim(db: Db, token: string | undefined): Promise<void> {
	if (!token) return;
	await db.delete(pendingOwnerClaim).where(eq(pendingOwnerClaim.tokenHash, hashToken(token)));
}

/** Every table whose rows belong to a user (and go with them if the user row is ever deleted). */
const OWNED: { table: PgTable; ownerId: PgColumn }[] = Object.values(schema).flatMap((t) => {
	if (!is(t, PgTable) || t === schema.auditEvent) return [];
	const ownerId = (getTableColumns(t) as Record<string, PgColumn>).ownerId;
	return ownerId ? [{ table: t as PgTable, ownerId }] : [];
});

/** Does this user row hold anything: people, tasks, conversations, agents, settings, ...? */
export async function ownsAnything(db: Db, userId: string): Promise<boolean> {
	for (const { table, ownerId } of OWNED) {
		const [row] = await db
			.select({ one: sql`1` })
			.from(table)
			.where(eq(ownerId, userId))
			.limit(1);
		if (row) return true;
	}
	return false;
}

const warned = new Set<string>();

/**
 * The named owner arrives, and another user row already has their email (email is unique, so
 * the sign-in could not be made). A sign-in never deletes a user row: that would take everything
 * the row owns with it. An empty row is moved out of the way (its email changed, its sessions
 * ended) and stays. One that owns anything is left alone and the sign-in is refused; moving the
 * data to a new account is never done by signing in.
 */
async function freeEmail(db: Db, email: string, sub: string, env: Env): Promise<boolean> {
	const rows = await db
		.select({ id: user.id })
		.from(user)
		.where(sql`lower(${user.email}) = ${email.trim().toLowerCase()}`);
	for (const row of rows) {
		const [mine] = await db
			.select({ id: account.id })
			.from(account)
			.where(
				and(
					eq(account.userId, row.id),
					eq(account.accountId, sub),
					eq(account.providerId, providerOf(env))
				)
			);
		if (mine) continue;
		if (await ownsAnything(db, row.id)) {
			if (!warned.has(sub)) {
				warned.add(sub);
				console.warn(
					`Sign-in refused: a Yapiba user that holds data already has this email under a different provider account. Nothing was changed. If that is you and the provider or its account id changed, set the provider back to the account used before.`
				);
			}
			return false;
		}
		await db
			.update(user)
			.set({ email: `replaced-${row.id}@invalid` })
			.where(eq(user.id, row.id));
		await db.delete(session).where(eq(session.userId, row.id));
	}
	return true;
}

/** The session check, as a last line behind `admit`. */
export async function maySignIn(db: Db, who: Who, env: Env = process.env): Promise<boolean> {
	return (await roleOf(db, who, env)) === 'owner';
}

/**
 * The first-run owner screen, for a password install. Open only while there is no user at all:
 * a database that has one gets its password from `npm run auth:reset`, never from a web page.
 */
export async function firstRunOpen(db: Db, env: Env = process.env): Promise<boolean> {
	if (usesProvider(env)) return false;
	const [any] = await db.select({ id: user.id }).from(user).limit(1);
	return !any;
}

// Kept on globalThis so a dev-server reload does not change the code already printed.
const setup = globalThis as { yapSetupCode?: string };

/** Printed in the server log, so only someone who can read it can become the owner. */
export function setupCode(log: (line: string) => void = console.warn): string {
	if (!setup.yapSetupCode) {
		setup.yapSetupCode = randomBytes(9).toString('base64url');
		log(`Yapiba has no owner yet. Setup code for the sign-in page: ${setup.yapSetupCode}`);
	}
	return setup.yapSetupCode;
}

export const isSetupCode = (given: string) =>
	timingSafeEqual(Buffer.from(hashToken(given.trim())), Buffer.from(hashToken(setupCode())));

/**
 * The first run without a screen: `OWNER_BOOTSTRAP_PASSWORD` and `OWNER_EMAIL` make the owner.
 * Read only while there is no user, so changing or removing it later does nothing. A value that
 * cannot be used is said in the log, and the first-run screen stays.
 */
export async function bootstrapOwner(
	db: Db,
	env: Env = process.env,
	log: (line: string) => void = console.warn
): Promise<boolean> {
	const password = env.OWNER_BOOTSTRAP_PASSWORD;
	if (!password || !(await firstRunOpen(db, env))) return false;
	const email = env.OWNER_EMAIL?.trim() ?? '';
	const { min, max } = PASSWORD_LENGTH;
	if (!z.email().safeParse(email).success || password.length < min || password.length > max) {
		log(
			`OWNER_BOOTSTRAP_PASSWORD was not used: it needs OWNER_EMAIL, and ${min} to ${max} characters.`
		);
		return false;
	}
	const made = await createOwner(db, { name: 'Owner', email, password }, env);
	if (made) log('The owner account was made from OWNER_BOOTSTRAP_PASSWORD. You can remove it now.');
	return made;
}

/** Makes the first user, with a password, as the owner. False when the first run is over. */
export async function createOwner(
	db: Db,
	who: { name: string; email: string; password: string },
	env: Env = process.env
): Promise<boolean> {
	if (!(await firstRunOpen(db, env))) return false;
	const id = randomUUID();
	const email = who.email.trim().toLowerCase();
	const password = await hashPassword(who.password);
	return db.transaction(async (tx) => {
		// A provider claim left with no user behind it. The one row then settles a race.
		await tx.delete(ownerClaim).where(ne(ownerClaim.providerId, PASSWORD));
		const claimed = await tx
			.insert(ownerClaim)
			.values({ id: OWNER_ROW_ID, providerId: PASSWORD, sub: id, email })
			.onConflictDoNothing()
			.returning({ id: ownerClaim.id });
		if (!claimed.length) return false;
		await tx.insert(user).values({ id, name: who.name.trim(), email });
		await tx
			.insert(account)
			.values({ id: randomUUID(), userId: id, accountId: id, providerId: PASSWORD, password });
		return true;
	});
}

export type Reset =
	| { ok: true; email: string }
	| { ok: false; reason: 'provider' | 'which_account' | 'email_taken' | 'bad_password' };

/**
 * `npm run auth:reset`: gives the owner a new password, for someone with a shell on the server.
 * The owner is the claimed password account; failing that, the one user that holds data, or the
 * one user there is (say after turning a provider off). Everyone is signed out. No user row is
 * ever deleted, and no data moves between users.
 */
export async function resetPassword(
	db: Db,
	want: { email?: string; password: string; name?: string },
	env: Env = process.env
): Promise<Reset> {
	if (usesProvider(env)) return { ok: false, reason: 'provider' };
	const { min, max } = PASSWORD_LENGTH;
	if (want.password.length < min || want.password.length > max)
		return { ok: false, reason: 'bad_password' };
	const asked = want.email?.trim().toLowerCase() || undefined;
	const users = await db.select({ id: user.id, email: user.email }).from(user);
	if (!users.length) {
		if (!asked) return { ok: false, reason: 'which_account' };
		const made = { name: want.name ?? 'Owner', email: asked, password: want.password };
		return (await createOwner(db, made, env))
			? { ok: true, email: asked }
			: { ok: false, reason: 'which_account' };
	}

	const claimed = await pinnedOwnerSub(db, env);
	let owner = users.find((u) => u.id === claimed);
	if (!owner) {
		const holding = [];
		for (const u of users) if (await ownsAnything(db, u.id)) holding.push(u);
		const among = holding.length ? holding : users;
		owner = among.length === 1 ? among[0] : among.find((u) => u.email.toLowerCase() === asked);
	}
	if (!owner) return { ok: false, reason: 'which_account' };
	const email = asked ?? owner.email.toLowerCase();
	if (users.some((u) => u.id !== owner.id && u.email.toLowerCase() === email))
		return { ok: false, reason: 'email_taken' };

	const password = await hashPassword(want.password);
	const id = owner.id;
	await db.transaction(async (tx) => {
		await tx.update(user).set({ email }).where(eq(user.id, id));
		const mine = and(eq(account.userId, id), eq(account.providerId, PASSWORD));
		const [has] = await tx.select({ id: account.id }).from(account).where(mine);
		if (has) await tx.update(account).set({ password, accountId: id }).where(mine);
		else
			await tx
				.insert(account)
				.values({ id: randomUUID(), userId: id, accountId: id, providerId: PASSWORD, password });
		const claim = { providerId: PASSWORD, sub: id, email };
		await tx
			.insert(ownerClaim)
			.values({ id: OWNER_ROW_ID, ...claim })
			.onConflictDoUpdate({ target: ownerClaim.id, set: claim });
		await tx.delete(pendingOwnerClaim);
		await tx.delete(session);
	});
	return { ok: true, email };
}

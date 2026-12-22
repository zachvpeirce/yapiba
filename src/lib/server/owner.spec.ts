import { beforeAll, describe, expect, it } from 'vitest';
import { openDb, type Db } from './db/index.ts';
import { account, person, session, user } from './db/schema.ts';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { count, eq } from 'drizzle-orm';
import {
	admit,
	bootstrapOwner,
	cancelPendingOwnerClaim,
	confirmOwnerClaim,
	createOwner,
	createPendingOwnerClaim,
	firstRunOpen,
	isSetupCode,
	maySignIn,
	ownerUserId,
	pinnedOwnerSub,
	readPendingOwnerClaim,
	resetPassword,
	roleOf,
	setupCode
} from './owner.ts';
import { ensureUser } from './records.ts';

let db: Db;
// A provider install. The password's own tests are at the end.
const OIDC = { OIDC_ISSUER: 'https://sso.example' };
const env = { ...OIDC, OWNER_EMAIL: 'Me@Example.com', OIDC_PROVIDER_ID: 'sso' };

beforeAll(async () => {
	db = await openDb({});
	await ensureUser(db, { id: 'u-me', name: 'me', email: 'me@example.com' });
	await ensureUser(db, { id: 'u-other', name: 'other', email: 'other@example.com' });
	await db.insert(account).values([
		{ id: 'a1', userId: 'u-me', accountId: 'sub-me', providerId: 'sso' },
		{ id: 'a2', userId: 'u-other', accountId: 'sub-other', providerId: 'sso' }
	]);
});

describe('the owner by email', () => {
	it('is the verified account with the owner email, whatever the case', async () => {
		expect(
			await roleOf(db, { id: 'u-me', email: 'ME@example.com', emailVerified: true }, env)
		).toBe('owner');
	});
	it('is nobody while the email is unverified', async () => {
		expect(
			await roleOf(db, { id: 'u-me', email: 'me@example.com', emailVerified: false }, env)
		).toBeUndefined();
		expect(await roleOf(db, { id: 'u-me', email: 'me@example.com' }, env)).toBeUndefined();
	});
	it('is not someone else', async () => {
		expect(
			await roleOf(db, { id: 'u-other', email: 'other@example.com', emailVerified: true }, env)
		).toBeUndefined();
	});
});

describe('the owner by OWNER_SUB', () => {
	const pinned = { ...env, OWNER_SUB: 'sub-me' };
	it('is the account with that sub, verified email or not, with any email', async () => {
		expect(
			await roleOf(db, { id: 'u-me', email: 'changed@example.com', emailVerified: false }, pinned)
		).toBe('owner');
		expect(await ownerUserId(db, pinned)).toBe('u-me');
	});
	it('is not an account with the owner email but another sub', async () => {
		expect(
			await roleOf(db, { id: 'u-other', email: 'me@example.com', emailVerified: true }, pinned)
		).toBeUndefined();
	});
	it('is nobody if no account has that sub, and so reads no messages', async () => {
		expect(await ownerUserId(db, { ...env, OWNER_SUB: 'nope' })).toBeUndefined();
	});
	it('only counts the configured provider', async () => {
		expect(
			await roleOf(
				db,
				{ id: 'u-me', email: 'me@example.com', emailVerified: true },
				{ ...pinned, OIDC_PROVIDER_ID: 'other' }
			)
		).toBeUndefined();
	});
});

describe('ownerUserId by email', () => {
	it('finds the verified owner row only', async () => {
		expect(await ownerUserId(db, env)).toBeUndefined(); // ensureUser rows are not verified
		expect(await ownerUserId(db, {})).toBeUndefined();
	});
});

describe('who may sign in', () => {
	it('refuses a row whose owner email is unverified', async () => {
		expect(
			await maySignIn(db, { id: 'u-me', email: 'me@example.com', emailVerified: false }, env)
		).toBe(false);
	});
	it('refuses everyone else, whatever an old ALLOWED_EMAILS says', async () => {
		const who = { id: 'u-other', email: 'other@example.com', emailVerified: true };
		expect(await maySignIn(db, who, { ...env, ALLOWED_EMAILS: 'other@example.com' })).toBe(false);
	});
	it('with OWNER_SUB set, refuses an account with the owner email but another sub', async () => {
		const impostor = { id: 'u-other', email: 'me@example.com', emailVerified: true };
		expect(await maySignIn(db, impostor, { ...env, OWNER_SUB: 'sub-me' })).toBe(false);
	});
});

describe('admit, before anything is written', () => {
	const sso = { ...OIDC, OWNER_EMAIL: 'me@example.com', OIDC_PROVIDER_ID: 'sso' };
	const p = (sub: string, email: string, emailVerified = true) => ({ sub, email, emailVerified });
	it('lets in the verified owner email, and says why when unverified', async () => {
		expect(await admit(db, p('x', 'ME@example.com'), sso)).toEqual({ ok: true });
		expect(await admit(db, p('x', 'me@example.com', false), sso)).toEqual({
			ok: false,
			reason: 'email_not_verified'
		});
	});
	it('refuses a stranger as not invited', async () => {
		expect(await admit(db, p('x', 'who@example.com'), sso)).toEqual({
			ok: false,
			reason: 'not_invited'
		});
	});
	it('with OWNER_SUB, lets in that account whatever its email, and not the owner email under another sub', async () => {
		const env = { ...sso, OWNER_SUB: 'sub-me' };
		expect(await admit(db, p('sub-me', 'new@example.com', false), env)).toEqual({ ok: true });
		expect(await admit(db, p('sub-twin', 'me@example.com'), env)).toEqual({
			ok: false,
			reason: 'not_invited'
		});
	});
});

describe('a sign-in never deletes a user, and so never what the user holds', () => {
	const people = async (id: string) =>
		(await db.select({ n: count() }).from(person).where(eq(person.ownerId, id)))[0].n;
	const make = async (id: string, email: string, sub: string, provider = 'sso', data = 0) => {
		await ensureUser(db, { id, name: id, email });
		await db
			.insert(account)
			.values({ id: `acc-${id}`, userId: id, accountId: sub, providerId: provider });
		for (let i = 0; i < data; i++)
			await db.insert(person).values({ ownerId: id, id: `p${i}`, data: {} });
	};
	const profile = (sub: string) => ({ sub, email: 'keeper@example.com', emailVerified: true });

	it('keeps all 6 people when the owner has a new sub, and refuses', async () => {
		await make('k1', 'keeper@example.com', 'old-sub', 'sso', 6);
		const env = {
			...OIDC,
			OWNER_EMAIL: 'keeper@example.com',
			OIDC_PROVIDER_ID: 'sso',
			OWNER_SUB: 'new-sub'
		};
		expect(await admit(db, profile('new-sub'), env)).toEqual({
			ok: false,
			reason: 'owned_by_another'
		});
		expect(await people('k1')).toBe(6);
		expect((await db.select().from(user).where(eq(user.id, 'k1'))).length).toBe(1);
	});

	it('keeps all 6 people when the provider id is renamed with the same sub', async () => {
		await make('k2', 'keeper2@example.com', 'same-sub', 'sso', 6);
		const env = {
			...OIDC,
			OWNER_EMAIL: 'keeper2@example.com',
			OIDC_PROVIDER_ID: 'sso2',
			OWNER_SUB: 'same-sub'
		};
		const p = { sub: 'same-sub', email: 'keeper2@example.com', emailVerified: true };
		expect(await admit(db, p, env)).toEqual({ ok: false, reason: 'owned_by_another' });
		expect(await people('k2')).toBe(6);
	});

	it('moves an empty row with that email out of the way, and keeps the row', async () => {
		await make('e1', 'empty@example.com', 'squat-sub');
		await db
			.insert(session)
			.values({ id: 's-e1', userId: 'e1', token: 't-e1', expiresAt: new Date(Date.now() + 1e6) });
		const env = {
			...OIDC,
			OWNER_EMAIL: 'empty@example.com',
			OIDC_PROVIDER_ID: 'sso',
			OWNER_SUB: 'real-sub'
		};
		expect(
			await admit(db, { sub: 'real-sub', email: 'empty@example.com', emailVerified: false }, env)
		).toEqual({ ok: true });
		const [row] = await db.select().from(user).where(eq(user.id, 'e1'));
		expect(row.email).toBe('replaced-e1@invalid');
		expect((await db.select().from(session).where(eq(session.userId, 'e1'))).length).toBe(0);
	});

	it('is checked: no server code outside the tests deletes from the user table', () => {
		const files = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)]
			);
		const offenders = files('src')
			.filter((f) => /\.(ts|svelte)$/.test(f) && !/\.spec\.ts$/.test(f))
			.filter((f) => /\.delete\(\s*(schema\.)?user\s*\)/.test(readFileSync(f, 'utf8')));
		expect(offenders).toEqual([]);
	});
});

describe('first-run owner claim', () => {
	const claimEnv = { ...OIDC, OWNER_EMAIL: 'first@example.com', OIDC_PROVIDER_ID: 'sso' };

	it('creates a pending claim only for unverified OWNER_EMAIL on a fresh DB, and confirms it once', async () => {
		const fresh = await openDb({});

		// Wrong email is never offered a claim.
		expect(
			await createPendingOwnerClaim(
				fresh,
				{ sub: 'sub-other', email: 'other@example.com', name: 'Other' },
				claimEnv
			)
		).toBeUndefined();

		// Matching owner email gets a short-lived pending claim.
		const now = new Date('2026-12-14T20:00:00Z');
		const token = await createPendingOwnerClaim(
			fresh,
			{ sub: 'sub-first', email: 'FIRST@example.com', name: 'First Owner' },
			claimEnv,
			now
		);
		expect(token).toBeTruthy();
		expect(await readPendingOwnerClaim(fresh, token, claimEnv, now)).toMatchObject({
			sub: 'sub-first',
			email: 'FIRST@example.com',
			name: 'First Owner'
		});

		// Expired token is refused.
		expect(
			await readPendingOwnerClaim(fresh, token, claimEnv, new Date(now.getTime() + 11 * 60_000))
		).toBeUndefined();

		// Confirming stores the account id in DB and closes the claim window.
		expect(await confirmOwnerClaim(fresh, token, claimEnv, now)).toEqual({
			ok: true,
			sub: 'sub-first',
			email: 'FIRST@example.com'
		});
		expect(await pinnedOwnerSub(fresh, claimEnv)).toBe('sub-first');

		// Claimed sub is now admitted even with emailVerified: false.
		expect(
			await admit(
				fresh,
				{ sub: 'sub-first', email: 'first@example.com', emailVerified: false },
				claimEnv
			)
		).toEqual({ ok: true });

		// A second account with OWNER_EMAIL is refused and gets no claim.
		expect(
			await admit(
				fresh,
				{ sub: 'sub-second', email: 'first@example.com', emailVerified: false },
				claimEnv
			)
		).toEqual({ ok: false, reason: 'not_invited' });
		expect(
			await createPendingOwnerClaim(
				fresh,
				{ sub: 'sub-second', email: 'first@example.com' },
				claimEnv
			)
		).toBeUndefined();
		expect(await confirmOwnerClaim(fresh, token, claimEnv, now)).toEqual({
			ok: false,
			reason: 'already_claimed'
		});
	});

	it('cancels a pending claim without pinning an owner', async () => {
		const fresh = await openDb({});
		const token = await createPendingOwnerClaim(
			fresh,
			{ sub: 'sub-cancel', email: 'first@example.com' },
			claimEnv
		);
		await cancelPendingOwnerClaim(fresh, token);
		expect(await readPendingOwnerClaim(fresh, token, claimEnv)).toBeUndefined();
		expect(await pinnedOwnerSub(fresh, claimEnv)).toBeUndefined();
	});

	it('refuses a pending claim if a verified owner signs in before confirmation', async () => {
		const fresh = await openDb({});
		const token = await createPendingOwnerClaim(
			fresh,
			{ sub: 'sub-unverified', email: 'first@example.com' },
			claimEnv
		);
		await fresh.insert(user).values({
			id: 'u-verified',
			name: 'Real Owner',
			email: 'first@example.com',
			emailVerified: true
		});
		expect(await readPendingOwnerClaim(fresh, token, claimEnv)).toBeUndefined();
		expect(await confirmOwnerClaim(fresh, token, claimEnv)).toEqual({
			ok: false,
			reason: 'already_claimed'
		});
	});
});

describe('the first run with a password', () => {
	const who = { name: 'Me', email: 'ME@Example.com', password: 'a long practice password' };

	it('makes one owner, and only one', async () => {
		const fresh = await openDb({});
		expect(await firstRunOpen(fresh, {})).toBe(true);
		expect(await createOwner(fresh, who, {})).toBe(true);
		const id = (await ownerUserId(fresh, {}))!;
		const email = 'me@example.com';
		expect(await roleOf(fresh, { id, email }, {})).toBe('owner');
		expect(await firstRunOpen(fresh, {})).toBe(false);
		expect(await createOwner(fresh, { ...who, email: 'b@example.com' }, {})).toBe(false);
		const [row] = await fresh.select().from(account);
		expect(row.password).not.toContain(who.password);
		// An OWNER_SUB left over from a provider says nothing about a password account.
		expect(await ownerUserId(fresh, { OWNER_SUB: 'x' })).toBe(id);
		// Turning a provider on does not make the password account its owner.
		expect(await roleOf(fresh, { id, email }, env)).toBeUndefined();
	});
	it('is closed to a database that already has a user, and to a provider install', async () => {
		expect(await firstRunOpen(db, {})).toBe(false);
		expect(await createOwner(db, who, {})).toBe(false);
		expect(await firstRunOpen(await openDb({}), OIDC)).toBe(false);
	});
	it('never takes an owner from an email', async () => {
		expect(
			await roleOf(
				db,
				{ id: 'u-me', email: 'me@example.com', emailVerified: true },
				{ OWNER_EMAIL: 'me@example.com' }
			)
		).toBeUndefined();
	});
	it('takes only the code it printed', () => {
		const code = setupCode(() => {});
		expect(isSetupCode(` ${code} `)).toBe(true);
		expect(isSetupCode(`${code}x`)).toBe(false);
		expect(isSetupCode('')).toBe(false);
	});
});

describe('the command-line reset', () => {
	const password = 'another long practice one';

	it('gives the one user holding data a password, deletes nobody, and signs everyone out', async () => {
		const fresh = await openDb({});
		await ensureUser(fresh, { id: 'u-data', name: 'me', email: 'me@example.com' });
		await ensureUser(fresh, { id: 'u-empty', name: 'x', email: 'x@example.com' });
		await fresh.insert(person).values({ ownerId: 'u-data', id: 'p1', data: {} });
		await fresh
			.insert(session)
			.values({ id: 's1', userId: 'u-data', token: 't1', expiresAt: new Date(Date.now() + 1e6) });
		expect(await resetPassword(fresh, { email: 'x@example.com', password }, {})).toEqual({
			ok: false,
			reason: 'email_taken'
		});
		expect(await resetPassword(fresh, { password }, {})).toEqual({
			ok: true,
			email: 'me@example.com'
		});
		expect(await ownerUserId(fresh, {})).toBe('u-data');
		expect(await fresh.select().from(session)).toHaveLength(0);
		expect(await fresh.select().from(user)).toHaveLength(2);
		// Again, with a new email: the same account.
		expect(await resetPassword(fresh, { email: 'New@Example.com', password }, {})).toEqual({
			ok: true,
			email: 'new@example.com'
		});
		expect(await fresh.select().from(account)).toHaveLength(1);
	});
	it('asks which account when two hold data', async () => {
		const fresh = await openDb({});
		for (const id of ['a', 'b']) {
			await ensureUser(fresh, { id, name: id, email: `${id}@example.com` });
			await fresh.insert(person).values({ ownerId: id, id: 'p', data: {} });
		}
		expect(await resetPassword(fresh, { password }, {})).toEqual({
			ok: false,
			reason: 'which_account'
		});
		expect((await resetPassword(fresh, { email: 'b@example.com', password }, {})).ok).toBe(true);
		expect(await ownerUserId(fresh, {})).toBe('b');
	});
	it('refuses a short password, and does nothing with a provider', async () => {
		expect(await resetPassword(db, { password: 'short' }, {})).toMatchObject({ ok: false });
		expect(await resetPassword(db, { password }, env)).toEqual({ ok: false, reason: 'provider' });
	});
});

describe('the bootstrap password', () => {
	const set = {
		OWNER_EMAIL: 'me@example.com',
		OWNER_BOOTSTRAP_PASSWORD: 'first practice password'
	};

	it('makes the owner once, and is never read again', async () => {
		const fresh = await openDb({});
		await bootstrapOwner(fresh, set, () => {});
		const id = await ownerUserId(fresh, {});
		expect(id).toBeDefined();
		const [before] = await fresh.select().from(account);
		await bootstrapOwner(
			fresh,
			{ ...set, OWNER_BOOTSTRAP_PASSWORD: 'another practice password' },
			() => {}
		);
		expect(await fresh.select().from(account)).toEqual([before]);
		expect(await fresh.select().from(user)).toHaveLength(1);
	});
	it('says why it was not used, without the value', async () => {
		const fresh = await openDb({});
		const said: string[] = [];
		await bootstrapOwner(fresh, { ...set, OWNER_BOOTSTRAP_PASSWORD: 'tooshort' }, (l) =>
			said.push(l)
		);
		await bootstrapOwner(fresh, { ...set, OWNER_EMAIL: '' }, (l) => said.push(l));
		expect(said).toHaveLength(2);
		expect(said.join()).not.toContain('tooshort');
		expect(said.join()).not.toContain(set.OWNER_BOOTSTRAP_PASSWORD);
		expect(await firstRunOpen(fresh, {})).toBe(true);
	});
	it('does nothing with a provider', async () => {
		const fresh = await openDb({});
		await bootstrapOwner(fresh, { ...set, ...OIDC }, () => {});
		expect(await fresh.select().from(user)).toHaveLength(0);
	});
});

/**
 * A password, or an OpenID Connect provider (Authentik, Keycloak, ...), proves who you are.
 * What you may do is decided in access.ts.
 */
import { eq } from 'drizzle-orm';
import { dev } from '$app/env';
import { getRequestEvent } from '$app/server';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth/minimal';
import { genericOAuth } from 'better-auth/plugins';
import { sveltekitCookies } from 'better-auth/svelte-kit';
import { getDb } from './db/index.ts';
import * as schema from './db/schema.ts';
import { APIError } from 'better-auth/api';
import { admit, createPendingOwnerClaim, maySignIn, PASSWORD_LENGTH } from './owner.ts';
import { oidcSettings, usesProvider } from './oidc.ts';

function providerPlugin(env: NodeJS.ProcessEnv) {
	const settings = oidcSettings(env);
	if (!settings.ok) throw new Error(settings.problem);
	const { oidc } = settings;
	return genericOAuth({
		config: [
			{
				providerId: oidc.id,
				name: oidc.name,
				pkce: oidc.pkce,
				// Before any row is written: a refused person leaves nothing behind.
				mapProfileToUser: async (profile) => {
					const db = await getDb(dev);
					const sub = String(profile.sub ?? profile.id ?? '');
					const email = String(profile.email ?? '');
					const verdict = await admit(db, {
						sub,
						email,
						emailVerified: profile.emailVerified === true
					});
					if (!verdict.ok) {
						if (verdict.reason === 'email_not_verified') {
							const token = await createPendingOwnerClaim(db, {
								providerId: oidc.id,
								sub,
								email,
								name: String(profile.name ?? '')
							});
							if (token) {
								try {
									getRequestEvent().locals.pendingOwnerClaimToken = token;
								} catch {
									// Outside a request event; nothing to attach.
								}
							}
						}
						throw new APIError('FORBIDDEN', {
							message: verdict.reason,
							code: verdict.reason.toUpperCase()
						});
					}
					return {};
				},
				discoveryUrl: `${env.OIDC_ISSUER!.replace(/\/$/, '')}/.well-known/openid-configuration`,
				requireIdTokenVerification: true,
				clientId: env.OIDC_CLIENT_ID!,
				clientSecret: env.OIDC_CLIENT_SECRET,
				scopes: oidc.scopes
			}
		]
	});
}

async function create() {
	const env = process.env;
	return betterAuth({
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		database: drizzleAdapter(await getDb(dev), { provider: 'pg', schema }),
		telemetry: { enabled: false },
		// A refused sign-in comes back to our own page, not the library's plain one.
		onAPIError: { errorURL: '/login' },
		// The last check before a session: the owner and nobody else.
		databaseHooks: {
			session: {
				create: {
					before: async (session) => {
						const db = await getDb(dev);
						const [who] = await db
							.select()
							.from(schema.user)
							.where(eq(schema.user.id, session.userId));
						if (!who || !(await maySignIn(db, who))) return false;
					}
				}
			}
		},
		// Limits are counted by the address hooks.server.ts worked out (ADDRESS_HEADER, XFF_DEPTH),
		// not by headers a caller can write.
		// Signed in until you sign out, as a phone app is: every visit starts the time again, and
		// 400 days is the longest a browser keeps a cookie.
		session: { expiresIn: 400 * 24 * 60 * 60 },
		advanced: {
			ipAddress: { ipAddressHeaders: ['x-yap-client-ip'] },
			useSecureCookies: (env.BETTER_AUTH_URL ?? '').startsWith('https://'),
			defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' }
		},
		// One provider account is one user. Without this, another account that merely has the
		// same email address would be joined to yours.
		// The provider's tokens are not used by this app; where they are kept they are encrypted.
		account: { accountLinking: { enabled: false }, encryptOAuthTokens: true },
		// Only without a provider. No sign-up here: the one account is made by the first-run screen
		// (owner.ts), so this door only checks a password.
		emailAndPassword: {
			enabled: !usesProvider(env),
			disableSignUp: true,
			minPasswordLength: PASSWORD_LENGTH.min,
			maxPasswordLength: PASSWORD_LENGTH.max,
			revokeSessionsOnPasswordReset: true
		},
		plugins: [
			...(usesProvider(env) ? [providerPlugin(env)] : []),
			// Must stay last.
			sveltekitCookies(getRequestEvent)
		]
	});
}

let auth: ReturnType<typeof create> | undefined;
export const getAuth = () => (auth ??= create());

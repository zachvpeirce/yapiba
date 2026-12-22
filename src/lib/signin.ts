import { disablePush } from './alerts.svelte.ts';

async function post(path: string, body: object) {
	const response = await fetch(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	if (!response.ok) throw new Error(String(response.status));
	return response.json();
}

export type LoginInfo = { provider: string | null; name?: string; logout?: string | null };

/** Which provider the server signs in through, and what to call it. */
export async function loginInfo(): Promise<LoginInfo> {
	const response = await fetch('/login/info');
	if (!response.ok) return { provider: null };
	return response.json();
}

export async function signIn(next = '/') {
	const { provider } = await loginInfo();
	if (!provider) throw new Error('not set up');
	// There is one account, so a new one is the first run: on to the setup wizard.
	const { url } = await post('/api/auth/sign-in/social', {
		provider,
		callbackURL: next,
		newUserCallbackURL: next === '/' ? '/setup' : next
	});
	window.location.assign(url);
}

/** Ends every sign-in, this one too. Agent tokens are not sign-ins, and stay. */
export async function signOutEverywhere() {
	await disablePush();
	await post('/api/auth/revoke-sessions', {});
	// The rest is as for one device: it also clears this browser's cookie.
	await signOut();
}

export async function signOut() {
	// A signed-out device must not go on being told about messages.
	await disablePush();
	// Asked before the session goes: the provider's address does not need one.
	const { logout } = await loginInfo().catch(() => ({ logout: null }) as LoginInfo);
	await post('/api/auth/sign-out', {});
	window.location.assign(logout || '/login');
}

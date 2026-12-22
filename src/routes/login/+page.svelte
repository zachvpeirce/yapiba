<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { nextAfterSignIn } from '#lib/next.ts';
	import { loginInfo, signIn } from '#lib/signin.ts';

	type PendingClaim = {
		email: string;
		name: string;
		sub: string;
		providerName: string;
	};

	// A connector (claude.ai) sent the owner here to approve it: go back to that page after signing in.
	const next = nextAfterSignIn(page.url.searchParams.get('next'));

	let name = $state('');
	let claim = $state<PendingClaim | null>(null);
	let claiming = $state(false);
	let claimed = $state(false);
	// Which sign-in to draw. Nothing until the server has said, so no button flashes up wrongly.
	let way = $state<'loading' | 'provider' | 'password' | 'first-run'>('loading');
	let email = $state('');
	let password = $state('');
	let ownerName = $state('');
	let code = $state('');
	let busy = $state(false);
	// The account was only just made: after signing in, go to the setup wizard.
	let fresh = false;

	// Kind words for why the provider's answer was not accepted. Nothing from the URL is shown.
	const WHY: Record<string, string> = {
		not_invited: 'That account is not the owner of this Yapiba.',
		email_not_verified:
			'Your sign-in provider says your email address is not verified, so it cannot be used. If this is your own Yapiba, the server log says how to fix it.',
		owned_by_another:
			'This Yapiba already belongs to another account. The server log says how to move it.',
		account_not_linked: 'That account cannot be used here.',
		signup_disabled: 'That account cannot be used here.'
	};
	const refused = page.url.searchParams.get('error');
	const wantsClaim = page.url.searchParams.get('claim') === '1' || refused === 'email_not_verified';
	let problem = $state(refused ? (WHY[refused] ?? 'Sign-in did not work. Try again.') : '');

	onMount(async () => {
		const [info, pending] = await Promise.all([
			loginInfo().catch(() => ({ name: '' }) as Awaited<ReturnType<typeof loginInfo>>),
			wantsClaim
				? fetch('/login/claim')
						.then((r) => (r.ok ? r.json() : { claim: null }))
						.catch(() => ({ claim: null }))
				: Promise.resolve({ claim: null })
		]);
		name = info.name ?? '';
		if ('password' in info && info.password) {
			const first = await fetch('/login/setup')
				.then((r) => r.json())
				.catch(() => ({ needed: false }));
			fresh = !!first.fresh;
			way = first.needed ? 'first-run' : 'password';
		} else way = 'provider';
		if (pending?.claim) {
			claim = pending.claim as PendingClaim;
			problem = '';
		}
	});

	const post = (path: string, body: object) =>
		fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});

	/** Signs in with the fields on screen, making the owner first on a new install. */
	async function submit(event: SubmitEvent) {
		event.preventDefault();
		busy = true;
		problem = '';
		try {
			if (way === 'first-run') {
				const made = await post('/login/setup', { code, name: ownerName, email, password });
				if (!made.ok) {
					problem = (await made.json().catch(() => ({}))).message ?? 'That did not work.';
					if (made.status === 409) way = 'password';
					return;
				}
				way = 'password';
				fresh = true;
			}
			const answer = await post('/api/auth/sign-in/email', { email, password });
			if (answer.ok) window.location.assign(fresh && next === '/' ? '/setup' : next);
			else
				problem =
					answer.status === 429
						? 'Too many tries. Wait a little, then try again.'
						: 'That email and password do not match.';
		} catch {
			problem = 'Could not reach Yapiba. Try again.';
		} finally {
			busy = false;
		}
	}

	async function start() {
		problem = '';
		try {
			await signIn(next);
		} catch {
			problem = 'Sign-in did not start. Try again in a moment.';
		}
	}

	async function confirmOwner() {
		claiming = true;
		problem = '';
		try {
			const response = await fetch('/login/claim', { method: 'POST' });
			const body = await response.json().catch(() => ({}));
			if (!response.ok || !body.ok) {
				problem =
					typeof body.message === 'string'
						? body.message
						: 'Could not confirm ownership. Try signing in again.';
				claim = null;
				return;
			}
			claimed = true;
			claim = null;
			await signIn(next);
		} catch {
			problem = 'Could not reach Yapiba to confirm ownership. Try again.';
		} finally {
			claiming = false;
		}
	}

	async function cancelClaim() {
		claiming = true;
		problem = '';
		try {
			await fetch('/login/claim', { method: 'DELETE' });
		} finally {
			claim = null;
			claiming = false;
		}
	}
</script>

<main class="mx-auto flex h-dvh max-w-md flex-col justify-center p-4">
	<div class="card p-6">
		<div class="text-center">
			<!-- The artwork has no background of its own, so it swaps with the theme:
			     colour on the light card, inverted on the dark one. -->
			<img src="/logo.svg" alt="" aria-hidden="true" class="mx-auto size-16 dark:hidden" />
			<img
				src="/logo-inverted.svg"
				alt=""
				aria-hidden="true"
				class="mx-auto hidden size-16 dark:block"
			/>
			<h1 class="mt-4 text-xl font-extrabold tracking-tight">Yapiba</h1>
			<p class="mt-1 text-xs muted">Relationships, messages, and tasks.</p>
		</div>

		{#if claim}
			<div class="mt-5 space-y-3 text-left">
				<div class="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
					<p class="text-xs font-bold text-amber-900 dark:text-amber-200">
						Confirm first-time owner
					</p>
					<p class="mt-1 text-xs leading-relaxed text-amber-900/90 dark:text-amber-200/90">
						{claim.providerName} reported your email address as unverified. Because no owner has been
						set up yet and this email matches the configured owner email, you can confirm this account
						now.
					</p>
				</div>

				<dl class="space-y-1.5 card-subtle p-3 text-xs">
					{#if claim.name}
						<div class="flex justify-between gap-2">
							<dt class="muted">Name</dt>
							<dd class="font-semibold">{claim.name}</dd>
						</div>
					{/if}
					<div class="flex justify-between gap-2">
						<dt class="muted">Email</dt>
						<dd class="font-semibold break-all">{claim.email}</dd>
					</div>
					<div class="flex justify-between gap-2">
						<dt class="muted">Provider</dt>
						<dd class="font-semibold">{claim.providerName}</dd>
					</div>
					<div class="flex justify-between gap-2">
						<dt class="muted">Account ID</dt>
						<dd class="font-mono text-[11px] break-all">{claim.sub}</dd>
					</div>
				</dl>

				<p class="text-[11px] leading-relaxed muted">
					Confirming trusts this first sign-in: this account ID becomes the permanent owner, and no
					other unverified account can claim it.
				</p>

				<div class="flex flex-col gap-2 pt-1">
					<button
						type="button"
						class="btn-primary !min-h-10 w-full text-sm"
						disabled={claiming}
						onclick={confirmOwner}
					>
						{claiming ? 'Confirming…' : 'Confirm as owner and sign in'}
					</button>
					<button
						type="button"
						class="btn-quiet w-full text-xs"
						disabled={claiming}
						onclick={cancelClaim}
					>
						Cancel
					</button>
				</div>
			</div>
		{:else if claimed}
			<div class="mt-5 space-y-3 text-center">
				<p class="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
					Owner account saved. Continuing to sign in…
				</p>
				<button class="btn-primary !min-h-10 w-full text-sm" onclick={start}>
					{name ? `Sign in with ${name}` : 'Sign in'}
				</button>
			</div>
		{:else if way === 'password' || way === 'first-run'}
			<form class="mt-5 space-y-3" onsubmit={submit}>
				{#if way === 'first-run'}
					<p class="text-xs leading-relaxed muted">
						Make the owner account. The setup code is in the server log.
					</p>
					<label class="block space-y-1">
						<span class="eyebrow">Setup code</span>
						<input
							class="w-full field"
							bind:value={code}
							required
							autocomplete="off"
							autocapitalize="off"
							spellcheck="false"
						/>
					</label>
					<label class="block space-y-1">
						<span class="eyebrow">Your name</span>
						<input class="w-full field" bind:value={ownerName} required autocomplete="name" />
					</label>
				{/if}
				<label class="block space-y-1">
					<span class="eyebrow">Email</span>
					<input
						class="w-full field"
						type="email"
						bind:value={email}
						required
						autocomplete="username"
					/>
				</label>
				<label class="block space-y-1">
					<span class="eyebrow">Password</span>
					<input
						class="w-full field"
						type="password"
						bind:value={password}
						required
						minlength={way === 'first-run' ? 12 : undefined}
						maxlength="128"
						autocomplete={way === 'first-run' ? 'new-password' : 'current-password'}
					/>
					{#if way === 'first-run'}
						<span class="block text-[11px] muted">At least 12 characters.</span>
					{/if}
				</label>
				<button class="btn-primary !min-h-10 w-full text-sm" disabled={busy}>
					{way === 'first-run' ? 'Create account and sign in' : 'Sign in'}
				</button>
				{#if way === 'password'}
					<p class="text-center text-[11px] muted">
						Forgot it? On the server, run <code>npm run auth:reset</code>.
					</p>
				{/if}
			</form>
		{:else if way === 'provider'}
			<button class="mt-5 btn-primary !min-h-10 w-full text-sm" onclick={start}>
				{name ? `Sign in with ${name}` : 'Sign in'}
			</button>
		{/if}

		{#if problem}
			<p
				role="status"
				class="mt-3 text-center text-xs font-semibold text-rose-600 dark:text-rose-400"
			>
				{problem}
			</p>
		{/if}
	</div>
</main>

<script lang="ts">
	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import { loginInfo, signOutEverywhere } from '#lib/signin.ts';

	// Waits for a second tap: it can't be undone.
	let asking = $state(false);
	let busy = $state(false);
	let problem = $state('');
	// The sign-in provider's name, when there is one.
	let provider = $state<string>();

	onMount(async () => {
		const info = await loginInfo().catch(() => undefined);
		if (info?.provider) provider = info.name;
	});

	async function confirm() {
		busy = true;
		problem = '';
		try {
			await signOutEverywhere();
		} catch {
			problem = 'That did not go through, so other devices may still be signed in. Try again.';
			busy = false;
		}
	}
</script>

<section class="max-w-2xl space-y-4">
	<div>
		<h2 class="text-lg font-extrabold tracking-tight">Security</h2>
		<p class="mt-1 text-xs leading-relaxed muted">
			A sign-in lasts until you end it, or a long time passes without use.
		</p>
	</div>

	<div class="space-y-3 card p-4">
		<h3 class="text-sm font-bold">Sign out everywhere</h3>
		{#if page.data.user?.local}
			<p class="text-xs leading-relaxed muted">
				This copy signs you in without an account, so there is nothing to sign out of.
			</p>
		{:else}
			<p class="text-xs leading-relaxed muted">
				Ends every sign-in, on every browser and phone, this one included. Those devices stop
				getting notifications. Agents keep their tokens; remove those under Agents.
			</p>
			<p class="text-xs leading-relaxed muted">
				{#if provider}
					If a device is lost, also end its session at {provider}: while that lasts, it can sign
					straight back in.
				{:else}
					If a device is lost and may have your password saved, change the password too: on the
					server, run <code class="code-inline">npm run auth:reset</code>.
				{/if}
			</p>
			<div class="flex flex-wrap gap-2">
				{#if asking}
					<button type="button" class="btn-primary" disabled={busy} onclick={confirm}>
						Confirm sign out everywhere
					</button>
					<button type="button" class="btn" disabled={busy} onclick={() => (asking = false)}>
						Cancel
					</button>
				{:else}
					<button type="button" class="btn" onclick={() => (asking = true)}>
						Sign out everywhere
					</button>
				{/if}
			</div>
		{/if}
		{#if problem}
			<p role="status" class="text-xs font-semibold text-rose-600 dark:text-rose-400">{problem}</p>
		{/if}
	</div>
</section>

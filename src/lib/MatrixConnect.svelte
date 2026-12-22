<!--
	Settings -> Channels when Matrix is the source: the server, the sending switch and the way to
	the bridge sign-in. The token goes to the server once and is never shown again.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import type { Health } from '#lib/channels.svelte.ts';
	import { askSource, messageSource } from '#lib/messageSource.svelte.ts';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';

	let {
		health,
		lastReadLabel,
		onChange
	}: { health?: Health; lastReadLabel?: string; onChange?: () => Promise<void> | void } = $props();

	let address = $state('');
	let token = $state('');
	let showForm = $state(false);
	let confirmDisconnect = $state(false);
	let busy = $state(false);
	let showBridges = $state(false);
	let bridges = $state('');
	let secret = $state('');
	let found = $state('');
	let problem = $state('');

	const status = $derived(messageSource.status);
	const matrix = $derived(status?.matrix);

	/** What is wrong with the connection, in words from the server. */
	const trouble = $derived(
		matrix?.problem ??
			(health && !['ok', 'off'].includes(health.beeper.state) ? health.beeper.text : '')
	);

	async function run(body: Record<string, unknown>, done?: () => void) {
		busy = true;
		found = problem = '';
		try {
			const answer = await askSource(body);
			if (body.action === 'test') found = `Your server answered as ${answer.userId}.`;
			else {
				done?.();
				await onChange?.();
			}
		} catch (error) {
			problem = (error as Error).message;
		} finally {
			busy = false;
		}
	}

	function saveBridgeList(event: SubmitEvent) {
		event.preventDefault();
		void run({ action: 'bridges', bridges, secret }, () => {
			secret = '';
			showBridges = false;
		});
	}

	function connect(event: SubmitEvent) {
		event.preventDefault();
		void run({ action: 'connect', address, token }, () => {
			token = '';
			showForm = false;
		});
	}
</script>

<SectionCard
	title="Matrix"
	headingLevel="h3"
	class={trouble ? '!border-amber-500/50' : ''}
	badge={status?.sample ? 'Practice mode' : undefined}
>
	{#if !status || !matrix}
		<p class="text-xs muted">Checking…</p>
	{:else if status.sample}
		<p class="text-xs leading-relaxed text-pretty muted">
			Off while practice data is showing, so it never reaches a Matrix server.
		</p>
	{:else}
		<div class="-mx-3.5 -my-3 divide-y divide-hairline">
			{#if matrix.connected}
				<div class={['px-3.5 py-3', trouble && 'bg-amber-500/[0.06]']} role="status">
					<p class="text-sm font-semibold">{trouble || 'Connected'}</p>
					<p class="mt-0.5 flex flex-wrap gap-x-1.5 text-xs muted">
						{#if lastReadLabel}<span class="tabular-nums">{lastReadLabel} ·</span>{/if}
						<span>{matrix.via === 'env' ? 'Set on the server' : 'Encrypted in database'}</span>
						{#if matrix.address}<span class="break-all">· {matrix.address}</span>{/if}
					</p>
				</div>

				{#if !matrix.problem}
					<div class="flex items-center justify-between gap-4 px-3.5 py-3">
						<div class="min-w-0">
							<p class="text-sm font-semibold">Allow sending messages</p>
							<p class="mt-0.5 text-xs leading-relaxed text-pretty muted">
								{#if matrix.canToggle}
									Reading and sending share one token. Leave this off for read-only mode.
								{:else}
									Set <code class="code-inline">YAP_ALLOW_SEND=1</code> where Yapiba runs and restart
									it, then switch this on.
								{/if}
							</p>
						</div>
						<Switch
							checked={matrix.sendOn}
							label="Allow sending messages"
							disabled={busy || !matrix.canToggle}
							onchange={() => run({ action: 'setSending', enabled: !matrix.sendOn })}
						/>
					</div>

					<div class="px-3.5 py-3">
						{#if matrix.bridges !== 'none' && !showBridges}
							<div class="flex flex-wrap items-center justify-between gap-2">
								<a class="btn" href={resolve('/settings/channels/matrix')}>Sign in to networks →</a>
								{#if matrix.bridges === 'db'}
									<span class="flex gap-1">
										<button type="button" class="btn-quiet" onclick={() => (showBridges = true)}>
											Change bridges
										</button>
										<button
											type="button"
											class="btn-quiet"
											disabled={busy}
											onclick={() => run({ action: 'removeBridges' })}
										>
											Remove
										</button>
									</span>
								{/if}
							</div>
						{:else if matrix.via === 'env'}
							<p class="text-xs leading-relaxed text-pretty muted">
								Sign bridges in with mautrix-manager. To do it from here, set
								<code class="code-inline">YAP_MATRIX_BRIDGES</code> and
								<code class="code-inline">YAP_MATRIX_PROVISIONING_SECRET_FILE</code>.
							</p>
						{:else if !showBridges}
							<button
								type="button"
								class="-ml-2 btn-quiet"
								aria-expanded="false"
								onclick={() => (showBridges = true)}
							>
								Set up bridge sign-in
							</button>
							<p class="text-xs text-pretty muted">
								To link WhatsApp and others from here. Or use mautrix-manager.
							</p>
						{:else}
							<form class="space-y-3" onsubmit={saveBridgeList}>
								<div class="space-y-1.5">
									<label for="matrix-bridges" class="block text-xs font-semibold">Bridges</label>
									<textarea
										id="matrix-bridges"
										class="w-full field font-mono sm:text-xs"
										rows="2"
										autocapitalize="none"
										spellcheck="false"
										required
										bind:value={bridges}
										disabled={busy}
										placeholder="whatsapp=http://192.168.1.10:29318"></textarea>
									<p class="text-[11px] muted">
										One a line, as name=address. Plain http works only on this computer or a private
										network.
									</p>
								</div>
								<div class="space-y-1.5">
									<label for="matrix-secret" class="block text-xs font-semibold">
										Provisioning secret
									</label>
									<input
										id="matrix-secret"
										type="password"
										class="w-full field font-mono sm:text-xs"
										autocomplete="off"
										required
										bind:value={secret}
										disabled={busy}
									/>
									<p class="text-[11px] muted">
										<code class="code-inline">provisioning.shared_secret</code> in each bridge’s config,
										the same in all of them.
									</p>
								</div>
								<div class="flex justify-end gap-2">
									<button
										type="button"
										class="mr-auto btn-quiet"
										onclick={() => {
											showBridges = false;
											secret = problem = '';
										}}
									>
										Cancel
									</button>
									<button
										type="submit"
										class="btn-primary"
										disabled={busy || !bridges.trim() || !secret.trim()}
									>
										Save
									</button>
								</div>
							</form>
						{/if}
					</div>
				{/if}
			{/if}

			<div class="px-3.5 py-3">
				{#if matrix.connected && !showForm}
					<div class="flex flex-wrap items-center justify-end gap-2">
						{#if confirmDisconnect}
							<span class="mr-auto text-xs muted">Remove the stored Matrix token?</span>
							<button type="button" class="btn-quiet" onclick={() => (confirmDisconnect = false)}>
								Cancel
							</button>
							<button
								type="button"
								class="btn-quiet font-semibold text-rose-600 dark:text-rose-400"
								disabled={busy}
								onclick={() => run({ action: 'disconnect' }, () => (confirmDisconnect = false))}
							>
								Yes, disconnect
							</button>
						{:else}
							<button
								type="button"
								class="mr-auto -ml-2 btn-quiet"
								aria-expanded="false"
								onclick={() => {
									address = matrix.address ?? address;
									showForm = true;
								}}
							>
								Change server or token
							</button>
							{#if matrix.via === 'db'}
								<button type="button" class="btn-quiet" onclick={() => (confirmDisconnect = true)}>
									Disconnect
								</button>
							{/if}
						{/if}
					</div>
				{:else}
					<form class="space-y-3" onsubmit={connect} oninput={() => (found = problem = '')}>
						{#if !matrix.connected}
							<p class="text-xs leading-relaxed text-pretty muted">
								Connect a Matrix server that only you use, with its bridges.
							</p>
						{/if}
						<div class="space-y-1.5">
							<label for="matrix-address" class="block text-xs font-semibold">Server address</label>
							<input
								id="matrix-address"
								class="w-full field sm:text-xs"
								inputmode="url"
								autocomplete="off"
								autocapitalize="none"
								spellcheck="false"
								required
								bind:value={address}
								disabled={busy}
								placeholder="https://matrix.example.com"
							/>
							<p class="text-[11px] muted">
								Plain http works only on this computer or a private network.
							</p>
						</div>
						<div class="space-y-1.5">
							<label for="matrix-token" class="block text-xs font-semibold">Access token</label>
							<input
								id="matrix-token"
								type="password"
								class="w-full field font-mono sm:text-xs"
								autocomplete="off"
								required
								bind:value={token}
								disabled={busy}
							/>
							<p class="text-[11px] muted">
								For your own account on that server. It can read and send everything.
							</p>
						</div>
						<div class="flex flex-wrap justify-end gap-2">
							{#if matrix.connected}
								<button
									type="button"
									class="mr-auto btn-quiet"
									onclick={() => {
										showForm = false;
										token = found = problem = '';
									}}
								>
									Cancel
								</button>
							{/if}
							<button
								type="button"
								class="btn-quiet"
								disabled={busy || !address.trim() || !token.trim()}
								onclick={() => run({ action: 'test', address, token })}
							>
								Test
							</button>
							<button
								type="submit"
								class="btn-primary"
								disabled={busy || !address.trim() || !token.trim()}
							>
								Connect
							</button>
						</div>
					</form>
				{/if}
				{#if problem}
					<p role="alert" class="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
						{problem}
					</p>
				{:else if found}
					<p
						role="status"
						class="mt-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400"
					>
						{found}
					</p>
				{/if}
			</div>
		</div>
	{/if}
</SectionCard>

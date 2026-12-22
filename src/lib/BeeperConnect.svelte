<!--
	The Beeper panel for Settings -> Channels. Follows Beeper Server's own setup state
	(needs login, email & code, verification via emojis or recovery code, ready), merges live
	ingest health + last-read status into one header/status strip, and hosts the explicit
	sending switch and disconnect action for owners.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import type { Health, HealthAccount } from '#lib/channels.svelte.ts';
	import { sync } from '#lib/sync.svelte.ts';

	type SasEmoji = { emoji: string; description: string };
	type VerificationView = {
		id: string;
		state: 'requested' | 'ready' | 'comparing' | 'confirmed' | 'done' | 'cancelled';
		direction?: 'incoming' | 'outgoing';
		actions: ('accept' | 'cancel' | 'sas.start' | 'sas.confirm')[];
		deviceName?: string;
		emojis?: SasEmoji[];
		decimals?: number[];
		cancelReason?: string;
	};
	type SetupStatus = {
		sample: boolean;
		phase: 'sample' | 'down' | 'needs_login' | 'awaiting_code' | 'needs_verification' | 'ready';
		tokenSource: 'db' | 'env' | 'none';
		tokenMissing: boolean;
		sendEnabled: boolean;
		canToggleSend: boolean;
		e2eeVerified: boolean;
		hasRecoveryKey: boolean;
		verifications: VerificationView[];
		accounts: HealthAccount[];
		address?: string;
		elsewhere?: boolean;
	};

	let {
		health,
		unreachable = false,
		lastReadLabel,
		onChange
	}: {
		health?: Health;
		unreachable?: boolean;
		lastReadLabel?: string;
		onChange?: () => Promise<void> | void;
	} = $props();

	const isOwner = $derived(!!page.data.user?.isOwner);

	let status = $state<SetupStatus>();
	let loading = $state(true);
	let busy = $state(false);
	let refreshing = $state(false);
	let problem = $state('');
	let email = $state('');
	let code = $state('');
	let recoveryKey = $state('');
	let showRecovery = $state(false);
	let confirmDisconnect = $state(false);
	let address = $state('');
	let token = $state('');
	let showAddress = $state(false);
	let found = $state('');
	let addressProblem = $state('');

	async function load(silent = false) {
		if (!isOwner) {
			loading = false;
			return;
		}
		if (!silent) problem = '';
		try {
			const response = await fetch('/api/beeper/setup');
			if (!response.ok) throw new Error(String(response.status));
			const next = (await response.json()) as SetupStatus;
			const prevPhase = status?.phase;
			status = next;
			if (!next.sample && !next.elsewhere) sync.canSend = next.sendEnabled;
			if (prevPhase && prevPhase !== next.phase) await onChange?.();
		} catch {
			if (!silent) problem = 'Could not check Beeper Server right now.';
		} finally {
			loading = false;
		}
	}

	async function refreshAll() {
		if (refreshing || busy) return;
		refreshing = true;
		try {
			await Promise.all([isOwner ? load() : Promise.resolve(), Promise.resolve(onChange?.())]);
		} finally {
			refreshing = false;
		}
	}

	async function post(payload: Record<string, unknown>, onSuccess?: (next: SetupStatus) => void) {
		busy = true;
		problem = '';
		try {
			const response = await fetch('/api/beeper/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(payload)
			});
			const body = await response.json().catch(() => ({}));
			if (!response.ok) {
				problem = typeof body.message === 'string' ? body.message : 'That did not work. Try again.';
				return false;
			}
			const next = body as SetupStatus;
			status = next;
			if (!next.sample) sync.canSend = next.sendEnabled;
			onSuccess?.(next);
			await onChange?.();
			return true;
		} catch {
			problem = 'Yapiba could not be reached. Try again in a moment.';
			return false;
		} finally {
			busy = false;
		}
	}

	async function testAddress() {
		busy = true;
		found = addressProblem = '';
		try {
			const response = await fetch('/api/beeper/setup', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'test', address, token })
			});
			const body = await response.json().catch(() => ({}));
			if (!response.ok) addressProblem = body.message ?? 'That did not work. Try again.';
			else if (!body.networks.length) found = 'Beeper answered. It has no networks yet.';
			else found = `Beeper answered, with ${body.networks.join(', ')}.`;
		} catch {
			addressProblem = 'Yapiba could not be reached. Try again in a moment.';
		} finally {
			busy = false;
		}
	}

	async function connect(event: SubmitEvent) {
		event.preventDefault();
		found = addressProblem = '';
		const connected = await post({ action: 'connect', address, token }, () => {
			token = '';
			showAddress = false;
		});
		// Shown beside the form rather than at the top of the other card.
		if (!connected) [addressProblem, problem] = [problem, ''];
	}

	onMount(() => {
		load();
	});

	// Poll every 2s while waiting on another device during verification.
	$effect(() => {
		if (!isOwner || status?.phase !== 'needs_verification') return;
		const timer = setInterval(() => void load(true), 2000);
		return () => clearInterval(timer);
	});

	async function sendEmailCode(event: SubmitEvent) {
		event.preventDefault();
		if (!email.trim()) return;
		await post({ action: 'sendCode', email: email.trim() });
	}

	async function verifyCode(event: SubmitEvent) {
		event.preventDefault();
		if (!code.trim()) return;
		await post({ action: 'verifyCode', code: code.trim() }, () => {
			code = '';
		});
	}

	async function submitRecovery(event: SubmitEvent) {
		event.preventDefault();
		if (!recoveryKey.trim()) return;
		await post({ action: 'recoveryKey', recoveryKey: recoveryKey.trim() }, () => {
			recoveryKey = '';
			showRecovery = false;
		});
	}

	const isSample = $derived(!!(status?.sample || sync.sample));

	const activeVerifications = $derived(
		(status?.verifications ?? []).filter((v) => v.state !== 'done')
	);
	const hasOpenVerification = $derived(activeVerifications.some((v) => v.state !== 'cancelled'));

	const hasHealthIssue = $derived(
		!isSample &&
			(unreachable || (!!health && health.beeper.state !== 'ok' && health.beeper.state !== 'off'))
	);

	const statusDot = $derived.by(() => {
		if (unreachable) return 'bg-amber-500';
		if (health && health.beeper.state !== 'ok' && health.beeper.state !== 'off') {
			return 'bg-amber-500';
		}
		if (health?.beeper.state === 'ok' || status?.phase === 'ready') return 'bg-emerald-500';
		if (!health) return 'bg-slate-400 motion-safe:animate-pulse';
		return 'bg-slate-400';
	});

	const statusHeadline = $derived.by(() => {
		if (unreachable) return 'Yapiba could not be reached just now';
		if (health && health.beeper.state !== 'ok' && health.beeper.state !== 'off') {
			return health.beeper.text;
		}
		if (health?.beeper.state === 'ok') return health.beeper.text.replace(/\.$/, '');
		if (status?.phase === 'ready') return 'Connected and ready';
		if (!health) return 'Checking on Beeper…';
		return health.beeper.text;
	});

	const badgeText = $derived.by(() => {
		if (isSample) return 'Practice mode';
		if (!isOwner) {
			if (unreachable) return 'Unreachable';
			if (!health) return undefined;
			if (health.beeper.state === 'ok') return 'Ready';
			if (health.beeper.state === 'off') return 'Off';
			return 'Needs attention';
		}
		if (!status) return undefined;
		if (status.phase === 'down') return 'Server offline';
		if (status.phase === 'needs_login' || status.tokenMissing) return 'Needs sign-in';
		if (status.phase === 'awaiting_code') return 'Waiting for code';
		if (status.phase === 'needs_verification') return 'Needs verification';
		if (status.phase === 'ready') {
			if (unreachable) return 'Unreachable';
			if (hasHealthIssue) return 'Needs attention';
			return 'Ready';
		}
		return 'Needs sign-in';
	});

	const showRefresh = $derived(
		!loading && !isSample && (!isOwner || status?.phase === 'ready' || status?.phase === 'down')
	);

	const showAttentionBorder = $derived(
		hasHealthIssue && (!isOwner || (status?.phase === 'ready' && !status.tokenMissing))
	);
</script>

{#snippet cancelButton(v: VerificationView, label: string)}
	{#if v.actions.includes('cancel')}
		<button
			type="button"
			class="btn-quiet text-xs"
			disabled={busy}
			onclick={() => post({ action: 'cancelVerification', id: v.id })}
		>
			{label}
		</button>
	{/if}
{/snippet}

{#snippet refreshAction()}
	{#if showRefresh}
		<button
			type="button"
			class="btn-quiet !min-h-7 !px-2 text-xs pointer-coarse:!min-h-11"
			disabled={busy || refreshing}
			aria-busy={refreshing}
			onclick={refreshAll}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				class={[
					'size-3.5 shrink-0 fill-none stroke-current stroke-2',
					refreshing && 'motion-safe:animate-spin'
				]}
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8" />
				<path d="M21 3v5h-5" />
			</svg>
			<span>{refreshing ? 'Refreshing…' : 'Refresh'}</span>
		</button>
	{/if}
{/snippet}

{#if !status?.elsewhere}
	<SectionCard
		title="Beeper"
		headingLevel="h3"
		badge={badgeText}
		actions={showRefresh ? refreshAction : undefined}
		class={showAttentionBorder ? '!border-amber-500/50' : ''}
	>
		{#if problem}
			<p
				role="alert"
				class="mb-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 dark:text-rose-300"
			>
				{problem}
			</p>
		{/if}

		{#if loading && isOwner}
			<div class="space-y-3 py-0.5" role="status">
				<span class="sr-only">Checking Beeper Server…</span>
				<div class="flex items-center gap-2.5">
					<span class="size-2.5 rounded-full bg-slate-500/25"></span>
					<div class="h-3.5 w-40 rounded bg-slate-500/15 motion-safe:animate-pulse"></div>
				</div>
				<div class="h-3 w-64 rounded bg-slate-500/10 motion-safe:animate-pulse"></div>
			</div>
		{:else if isSample}
			<p class="text-xs leading-relaxed text-pretty muted">
				Off while practice data is showing, so it never reaches Beeper Server.
			</p>
		{:else if !isOwner}
			<div class="-mx-3.5 -my-3 divide-y divide-hairline">
				<div
					class={['flex items-start gap-3 px-3.5 py-3', hasHealthIssue && 'bg-amber-500/[0.06]']}
					role="status"
				>
					<span aria-hidden="true" class={['mt-1.5 size-2 shrink-0 rounded-full', statusDot]}
					></span>
					<div class="min-w-0 flex-1">
						<p class="text-sm font-semibold">{statusHeadline}</p>
						{#if unreachable}
							<p class="mt-0.5 text-xs muted">This will check again automatically.</p>
						{:else if lastReadLabel && health?.beeper.state !== 'off'}
							<p class="mt-0.5 text-xs muted tabular-nums">{lastReadLabel}</p>
						{/if}
					</div>
				</div>
				<p class="px-3.5 py-2.5 text-xs muted">
					Only the owner can connect or configure Beeper Server.
				</p>
			</div>
		{:else if status}
			{#if status.phase === 'down'}
				<div class="space-y-3">
					<p class="text-xs leading-relaxed text-pretty">
						Beeper Server did not answer. Check that it is running, then check again. Or connect a
						Beeper that is running elsewhere, by its address and a token.
					</p>
					<button
						type="button"
						class="btn-quiet text-xs"
						disabled={busy || refreshing}
						onclick={refreshAll}
					>
						Check again
					</button>
				</div>
			{:else if status.phase === 'needs_login' || status.tokenMissing}
				<div class="space-y-3">
					<p class="text-xs leading-relaxed text-pretty muted">
						{#if status.tokenMissing}
							Beeper Server is already signed in, but Yapiba does not have a saved access token yet.
							Sign in with your Beeper email to store an encrypted token in the database.
						{:else}
							Sign in to Beeper Server with your Beeper email address. Beeper will email you a
							sign-in code.
						{/if}
					</p>
					<form class="space-y-1.5" onsubmit={sendEmailCode}>
						<label for="beeper-email" class="block text-xs font-semibold">Beeper email</label>
						<div class="flex flex-wrap gap-2">
							<input
								id="beeper-email"
								type="email"
								autocomplete="email"
								required
								bind:value={email}
								disabled={busy}
								placeholder="you@example.com"
								class="min-w-52 flex-1 field sm:text-xs"
							/>
							<button type="submit" class="btn-primary text-xs" disabled={busy || !email.trim()}>
								{busy ? 'Sending…' : 'Send code'}
							</button>
						</div>
					</form>
				</div>
			{:else if status.phase === 'awaiting_code'}
				<div class="space-y-3">
					<p class="text-xs leading-relaxed text-pretty muted">
						Enter the code Beeper emailed to you. Once accepted, Yapiba encrypts and stores the
						access token in the database.
					</p>
					<form class="space-y-1.5" onsubmit={verifyCode}>
						<label for="beeper-code" class="block text-xs font-semibold">Sign-in code</label>
						<div class="flex flex-wrap gap-2">
							<input
								id="beeper-code"
								type="text"
								inputmode="numeric"
								autocomplete="one-time-code"
								required
								bind:value={code}
								disabled={busy}
								placeholder="6-digit code"
								class="min-w-40 flex-1 field font-mono tracking-wider sm:text-xs"
							/>
							<button type="submit" class="btn-primary text-xs" disabled={busy || !code.trim()}>
								{busy ? 'Signing in…' : 'Complete sign-in'}
							</button>
						</div>
					</form>
					<div class="flex items-center gap-2">
						<button
							type="button"
							class="btn-quiet text-xs"
							disabled={busy}
							onclick={() => post({ action: 'resetEmail' })}
						>
							Use a different email
						</button>
					</div>
				</div>
			{:else if status.phase === 'needs_verification'}
				<div class="space-y-4">
					<p class="text-xs leading-relaxed text-pretty muted">
						Beeper is signed in and needs encryption verification before reading messages. Verify by
						comparing emojis with another Beeper app, or enter your recovery code.
					</p>

					<div class="space-y-2.5 card-subtle p-3">
						<div class="flex items-center justify-between gap-2">
							<div>
								<p class="text-xs font-bold">Compare emojis with another device</p>
								<p class="text-[11px] muted">
									Open Beeper on your phone or computer to confirm the same 7 emojis.
								</p>
							</div>
							{#if !hasOpenVerification}
								<button
									type="button"
									class="btn-primary shrink-0 text-xs"
									disabled={busy}
									onclick={() => post({ action: 'startVerification' })}
								>
									Start verification
								</button>
							{/if}
						</div>

						{#each activeVerifications as v (v.id)}
							<div class="space-y-2.5 rounded-lg border border-hairline surface-panel p-3">
								<div class="flex flex-wrap items-center justify-between gap-2">
									<span class="text-xs font-semibold">
										{v.deviceName ? `Device: ${v.deviceName}` : 'Verification request'}
									</span>
									<span class="chip bg-blue-500/12 text-blue-700 dark:text-blue-300">
										{v.state === 'requested'
											? v.direction === 'incoming'
												? 'Incoming request'
												: 'Waiting for device'
											: v.state === 'ready'
												? 'Accepted'
												: v.state === 'comparing'
													? 'Compare emojis'
													: v.state === 'confirmed'
														? 'Waiting for confirmation'
														: 'Cancelled'}
									</span>
								</div>

								{#if v.state === 'requested'}
									<p class="text-xs muted">
										{#if v.direction === 'outgoing'}
											Accept the request on your other Beeper device.
										{:else if v.direction === 'incoming'}
											Another Beeper device is asking to verify this one.
										{:else}
											Accept the verification prompt on your other Beeper device, or accept an
											incoming request here.
										{/if}
									</p>
									<div class="flex flex-wrap gap-2">
										{#if v.actions.includes('accept')}
											<button
												type="button"
												class="btn-quiet text-xs"
												disabled={busy}
												onclick={() => post({ action: 'acceptVerification', id: v.id })}
											>
												Accept here
											</button>
										{/if}
										{@render cancelButton(v, 'Cancel')}
									</div>
								{:else if v.state === 'ready'}
									<p class="text-xs muted">Both devices are ready. Show the emojis to compare.</p>
									<div class="flex flex-wrap gap-2">
										{#if v.actions.includes('sas.start')}
											<button
												type="button"
												class="btn-primary text-xs"
												disabled={busy}
												onclick={() => post({ action: 'startSas', id: v.id })}
											>
												Show emojis
											</button>
										{/if}
										{@render cancelButton(v, 'Cancel')}
									</div>
								{:else if v.state === 'comparing'}
									{#if v.emojis?.length}
										<div
											class="grid grid-cols-2 gap-2 sm:grid-cols-4"
											aria-label="Verification emojis"
										>
											{#each v.emojis as item, index (`${v.id}-${index}`)}
												<div
													class="flex flex-col items-center rounded-lg border border-hairline px-2 py-2 text-center"
												>
													<span class="text-2xl leading-none" aria-hidden="true">{item.emoji}</span>
													<span class="mt-1 text-[11px] font-semibold">{item.description}</span>
												</div>
											{/each}
										</div>
									{:else if v.decimals?.length}
										<p class="font-mono text-sm font-bold tracking-widest">
											{v.decimals.join(' · ')}
										</p>
									{/if}
									<div class="flex flex-wrap gap-2">
										{#if !v.actions.includes('sas.confirm')}
											<p class="w-full text-xs muted">
												Finish confirming on your other Beeper device…
											</p>
										{:else}
											<button
												type="button"
												class="btn-primary text-xs"
												disabled={busy}
												onclick={() => post({ action: 'confirmSas', id: v.id })}
											>
												They match
											</button>
										{/if}
										{@render cancelButton(v, 'They don’t match (cancel)')}
									</div>
								{:else if v.state === 'confirmed'}
									<p class="text-xs muted">
										Confirmed here. Finish confirming on your other Beeper device…
									</p>
									{@render cancelButton(v, 'Cancel')}
								{:else if v.state === 'cancelled'}
									<p class="text-xs font-medium text-amber-700 dark:text-amber-300">
										Verification was cancelled{v.cancelReason ? `: ${v.cancelReason}` : '.'} You can start
										a new verification or use your recovery code below.
									</p>
								{/if}
							</div>
						{/each}
					</div>

					{#if status.hasRecoveryKey}
						<div class="space-y-2 card-subtle p-3">
							<label for="beeper-recovery" class="block text-xs font-bold">
								Or verify with your recovery code
							</label>
							<p class="text-[11px] muted">
								Your recovery code is sent straight to Beeper Server and never stored or logged.
							</p>
							<form class="flex flex-wrap gap-2" onsubmit={submitRecovery}>
								<input
									id="beeper-recovery"
									type={showRecovery ? 'text' : 'password'}
									autocomplete="off"
									required
									bind:value={recoveryKey}
									disabled={busy}
									placeholder="Recovery code"
									class="min-w-48 flex-1 field font-mono sm:text-xs"
								/>
								<button
									type="button"
									class="btn-quiet text-xs"
									onclick={() => (showRecovery = !showRecovery)}
								>
									{showRecovery ? 'Hide' : 'Show'}
								</button>
								<button
									type="submit"
									class="btn-primary text-xs"
									disabled={busy || !recoveryKey.trim()}
								>
									{busy ? 'Verifying…' : 'Verify'}
								</button>
							</form>
						</div>
					{/if}
				</div>
			{:else if status.phase === 'ready'}
				<div class="-mx-3.5 -my-3 divide-y divide-hairline">
					<!-- Unified live connection & ingest status -->
					<div
						class={['flex items-start gap-3 px-3.5 py-3', hasHealthIssue && 'bg-amber-500/[0.06]']}
						role="status"
					>
						<span aria-hidden="true" class={['mt-1.5 size-2 shrink-0 rounded-full', statusDot]}
						></span>
						<div class="min-w-0 flex-1">
							<p class="text-sm font-semibold">{statusHeadline}</p>
							<p class="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs muted">
								{#if unreachable}
									<span>This will check again automatically.</span>
								{:else}
									{#if lastReadLabel && health?.beeper.state !== 'off'}
										<span class="tabular-nums">{lastReadLabel}</span>
										<span aria-hidden="true" class="opacity-40">·</span>
									{/if}
									<span>
										{status.tokenSource === 'db' ? 'Encrypted in database' : 'Server token file'}
									</span>
									{#if status.address}
										<span aria-hidden="true" class="opacity-40">·</span>
										<span class="break-all">{status.address}</span>
									{/if}
								{/if}
							</p>
						</div>
					</div>

					<!-- Explicit sending permission -->
					<div class="flex items-center justify-between gap-4 px-3.5 py-3">
						<div class="min-w-0">
							<p class="text-sm font-semibold">Allow sending messages</p>
							<p class="mt-0.5 text-xs leading-relaxed text-pretty muted">
								{#if status.canToggleSend}
									Reading and sending share your Beeper token. Leave this off for read-only mode.
								{:else}
									Sending is controlled by <code class="code-inline">BEEPER_SEND_TOKEN_FILE</code>
									and <code class="code-inline">YAP_ALLOW_SEND</code>.
								{/if}
							</p>
						</div>
						{#if status.canToggleSend}
							<Switch
								checked={status.sendEnabled}
								label="Allow sending messages"
								disabled={busy}
								onchange={() => post({ action: 'setSending', enabled: !status!.sendEnabled })}
							/>
						{:else if status.sendEnabled}
							<span
								class="chip shrink-0 bg-emerald-500/12 text-emerald-700 ring-1 ring-emerald-500/20 ring-inset dark:bg-emerald-500/15 dark:text-emerald-300"
							>
								<span aria-hidden="true" class="size-1.5 rounded-full bg-emerald-500"></span>
								On
							</span>
						{:else}
							<span
								class="chip shrink-0 bg-slate-500/10 text-slate-600 ring-1 ring-slate-500/15 ring-inset dark:text-slate-400"
							>
								Off
							</span>
						{/if}
					</div>

					{#if status.tokenSource === 'db'}
						<div class="flex items-center justify-end gap-2 px-3.5 py-2.5">
							{#if confirmDisconnect}
								<span class="mr-auto text-xs muted">Remove stored Beeper token?</span>
								<button
									type="button"
									class="btn-quiet !min-h-7 text-xs pointer-coarse:!min-h-11"
									disabled={busy}
									onclick={() => (confirmDisconnect = false)}
								>
									Cancel
								</button>
								<button
									type="button"
									class="btn-quiet !min-h-7 text-xs font-semibold text-rose-600 hover:bg-rose-500/10 hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300 pointer-coarse:!min-h-11"
									disabled={busy}
									onclick={() =>
										post({ action: 'disconnect' }, () => {
											confirmDisconnect = false;
										})}
								>
									Yes, disconnect
								</button>
							{:else}
								<button
									type="button"
									class="btn-quiet !min-h-7 text-xs pointer-coarse:!min-h-11"
									disabled={busy}
									onclick={() => (confirmDisconnect = true)}
								>
									Disconnect
								</button>
							{/if}
						</div>
					{/if}
				</div>
			{/if}
		{/if}

		{#if isOwner && status && !isSample && !loading}
			<div class="-mx-3.5 mt-3 -mb-3 border-t border-hairline px-3.5 py-2.5">
				{#if !showAddress}
					<button
						type="button"
						class="-ml-2 btn-quiet text-xs pointer-coarse:!min-h-11"
						aria-expanded="false"
						onclick={() => {
							address = status?.address ?? address;
							showAddress = true;
						}}
					>
						{status.address ? 'Change address or token' : 'Connect by address and token'}
					</button>
				{:else}
					<p class="mb-3 text-xs leading-relaxed text-pretty muted">
						<span class="font-semibold">Connect by address and token.</span> For Beeper Desktop or a Beeper
						Server you already run.
					</p>
					<form class="space-y-3" onsubmit={connect} oninput={() => (found = addressProblem = '')}>
						<div class="space-y-1.5">
							<label for="beeper-address" class="block text-xs font-semibold">
								Beeper’s address
							</label>
							<input
								id="beeper-address"
								type="text"
								inputmode="url"
								autocomplete="off"
								autocapitalize="none"
								spellcheck="false"
								required
								bind:value={address}
								disabled={busy}
								placeholder="http://127.0.0.1:23373"
								class="w-full field sm:text-xs"
							/>
							<p class="text-[11px] muted">
								On this computer or your private network. Over plain http, the token crosses that
								network unencrypted.
							</p>
						</div>
						<div class="space-y-1.5">
							<label for="beeper-token" class="block text-xs font-semibold">Access token</label>
							<input
								id="beeper-token"
								type="password"
								autocomplete="off"
								required
								bind:value={token}
								disabled={busy}
								class="w-full field font-mono sm:text-xs"
							/>
							<p class="text-[11px] muted">
								Made in Beeper’s settings for its API. Sending also needs “Allow sensitive actions”
								there, and stays off until you switch it on here.
							</p>
						</div>
						{#if addressProblem}
							<p role="alert" class="text-xs font-semibold text-rose-700 dark:text-rose-300">
								{addressProblem}
							</p>
						{:else if found}
							<p role="status" class="text-xs font-semibold text-emerald-700 dark:text-emerald-400">
								{found}
							</p>
						{/if}
						<div class="flex flex-wrap justify-end gap-2">
							<button
								type="button"
								class="mr-auto btn-quiet text-xs pointer-coarse:!min-h-11"
								disabled={busy}
								onclick={() => {
									showAddress = false;
									token = found = addressProblem = '';
								}}
							>
								Cancel
							</button>
							<button
								type="button"
								class="btn-quiet text-xs pointer-coarse:!min-h-11"
								disabled={busy || !address.trim() || !token.trim()}
								onclick={testAddress}
							>
								Test
							</button>
							<button
								type="submit"
								class="btn-primary text-xs pointer-coarse:!min-h-11"
								disabled={busy || !address.trim() || !token.trim()}
							>
								Connect
							</button>
						</div>
					</form>
				{/if}
			</div>
		{/if}
	</SectionCard>
{/if}

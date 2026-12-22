<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import { encode } from 'uqr';
	import SectionCard from '#lib/SectionCard.svelte';
	import type { BridgeStatus, Step } from '#lib/server/matrix/provision.ts';

	type Status = { state: 'on' | 'off' | 'sample' | 'no-bridges'; bridges: BridgeStatus[] };

	let status = $state<Status>();
	let unreachable = $state(false);
	let problem = $state('');
	/** The sign-in under way: one at a time. */
	let step = $state<Step & { network: string }>();
	let values = $state<Record<string, string>>({});
	let busy = $state(false);
	let leaving = $state('');
	/** Aborts the request that is waiting on you, when you give up. */
	let waiting: AbortController | undefined;

	const address = resolve('/settings/channels/matrix/sign-in');

	async function look() {
		try {
			const response = await fetch(address);
			if (!response.ok) throw new Error();
			status = await response.json();
			unreachable = false;
		} catch {
			unreachable = true;
		}
	}

	async function ask(body: object, signal?: AbortSignal) {
		const response = await fetch(address, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body),
			signal
		});
		const answer = await response.json().catch(() => ({}));
		if (!response.ok) throw new Error(answer.problem ?? 'That did not work. Try again.');
		return answer;
	}

	async function follow(network: string, request: object) {
		waiting?.abort();
		const mine = (waiting = new AbortController());
		busy = true;
		problem = '';
		try {
			const next = (await ask(request, mine.signal)) as Step;
			if (mine.signal.aborted) return;
			values = {};
			step = { ...next, network };
			if (next.type === 'complete') await look();
			// A code or QR is on screen: this answers when it has been used, or gives a fresh one.
			if (next.type === 'display_and_wait') void follow(network, submission(step, {}));
		} catch (error) {
			if (mine.signal.aborted) return;
			problem = error instanceof Error ? error.message : 'That did not work. Try again.';
			// A mistyped entry can be corrected; anything else starts over.
			if (step?.type === 'display_and_wait') step = undefined;
		} finally {
			if (waiting === mine && step?.type !== 'display_and_wait') busy = false;
		}
	}

	const submission = (from: Step & { network: string }, fields: Record<string, string>) => ({
		action: 'step',
		network: from.network,
		process: from.process,
		step: from.step,
		type: from.type,
		txn: from.txn,
		fields
	});

	function begin(network: string, flow: string) {
		step = undefined;
		void follow(network, { action: 'start', network, flow });
	}

	function stop() {
		waiting?.abort();
		const had = step;
		step = undefined;
		busy = false;
		problem = '';
		if (had && had.type !== 'complete') {
			void ask({ action: 'cancel', network: had.network, process: had.process }).catch(() => {});
		}
	}

	async function signOut(network: string, login: string) {
		leaving = '';
		problem = '';
		try {
			await ask({ action: 'signOut', network, login });
		} catch (error) {
			problem = error instanceof Error ? error.message : 'That did not work. Try again.';
		}
		await look();
	}

	onMount(() => {
		void look();
		return () => waiting?.abort();
	});

	/** The dark squares of a QR code as one path. */
	function squares(text: string) {
		const { data, size } = encode(text, { border: 2 });
		const path = data
			.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')))
			.join('');
		return { path, size };
	}

	const STATES: Record<string, string> = {
		CONNECTED: 'Connected',
		CONNECTING: 'Connecting',
		BACKFILLING: 'Catching up',
		TRANSIENT_DISCONNECT: 'Reconnecting'
	};
	const inputType = (type: string) =>
		['password', 'token', '2fa_code'].includes(type)
			? 'password'
			: type === 'phone_number'
				? 'tel'
				: type === 'email'
					? 'email'
					: 'text';
</script>

<svelte:head><title>Matrix bridges · Yapiba</title></svelte:head>

<section class="flex max-w-2xl flex-col gap-3" aria-labelledby="matrix-title">
	<div>
		<a class="-ml-2 btn-quiet" href={resolve('/settings/channels')}>← Channels</a>
		<h2 id="matrix-title" class="text-lg font-bold">Matrix bridges</h2>
		<p class="text-xs muted">Sign your own Matrix server's bridges in to their networks.</p>
	</div>

	{#if problem}
		<p class="card px-3.5 py-2.5 text-sm text-amber-800 dark:text-amber-300" role="alert">
			{problem}
		</p>
	{/if}

	{#if unreachable}
		<p class="card px-3.5 py-3 text-sm">
			Could not load this.
			<button class="ml-2 btn" onclick={look}>Try again</button>
		</p>
	{:else if !status}
		<p class="card px-3.5 py-3 text-sm muted">Loading…</p>
	{:else if status.state === 'sample'}
		<p class="card px-3.5 py-3 text-sm muted">This is practice data, so no bridge is used.</p>
	{:else if status.state === 'off'}
		<p class="card px-3.5 py-3 text-sm text-pretty muted">
			No Matrix server is connected. Choose Matrix and connect yours in
			<a class="underline" href={resolve('/settings/channels')}>Channels</a> first.
		</p>
	{:else if status.state === 'no-bridges'}
		<p class="card px-3.5 py-3 text-sm text-pretty muted">
			Matrix is connected. To sign bridges in from here, first add their addresses in
			<a class="underline" href={resolve('/settings/channels')}>Channels</a>, under Matrix.
		</p>
	{/if}

	{#each status?.bridges ?? [] as bridge (bridge.network)}
		<SectionCard title={bridge.name} headingLevel="h3">
			{#if !bridge.reachable}
				<p class="text-sm muted">This bridge is not answering.</p>
			{:else}
				{#if bridge.logins.length}
					<ul class="mb-3 flex flex-col gap-2">
						{#each bridge.logins as login (login.id)}
							<li class="flex flex-wrap items-center gap-2 text-sm">
								<span class="font-semibold">{login.name}</span>
								<span class="chip bg-slate-500/10">
									{STATES[login.state] ?? 'Needs signing in again'}
								</span>
								<span class="ml-auto flex gap-1">
									{#if leaving === login.id}
										<button class="btn" onclick={() => signOut(bridge.network, login.id)}>
											Yes, disconnect
										</button>
										<button class="btn-quiet" onclick={() => (leaving = '')}>Keep</button>
									{:else}
										<button class="btn-quiet" onclick={() => (leaving = login.id)}>
											Disconnect
										</button>
									{/if}
								</span>
								{#if leaving === login.id}
									<p class="w-full text-xs muted">
										Signing in again needs your phone. Messages already here stay.
									</p>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}

				{#if step?.network === bridge.network}
					<div class="flex flex-col items-start gap-3" aria-live="polite">
						{#if step.instructions}
							<p class="text-sm text-pretty whitespace-pre-line">{step.instructions}</p>
						{/if}
						{#if step.type === 'display_and_wait'}
							{#if step.show === 'qr'}
								{@const qr = squares(step.data)}
								<svg
									class="w-full max-w-64 rounded-lg bg-white"
									viewBox="0 0 {qr.size} {qr.size}"
									role="img"
									aria-label="QR code to scan"
									shape-rendering="crispEdges"
								>
									<path d={qr.path} fill="black" />
								</svg>
							{:else if step.show === 'code' || step.show === 'emoji'}
								<p class="font-mono text-3xl font-bold tracking-widest select-all">{step.data}</p>
							{/if}
							<p class="text-xs muted">Waiting for you…</p>
						{:else if step.type === 'user_input' || step.type === 'cookies'}
							{#if step.type === 'cookies'}
								<p class="text-xs text-pretty muted">
									This network signs in on its own site. Sign in there in a private window, then
									copy each value below from the browser's developer tools. It goes straight to the
									bridge. <a
										class="underline"
										href="https://github.com/mautrix/manager"
										target="_blank"
										rel="external noreferrer"
									>
										mautrix-manager
									</a> can do this for you.
								</p>
								{#if step.url}
									<a class="btn" href={step.url} target="_blank" rel="external noreferrer">
										Open the site
									</a>
								{/if}
							{/if}
							<form
								class="flex w-full max-w-sm flex-col gap-2"
								onsubmit={(e) => {
									e.preventDefault();
									if (step) void follow(step.network, submission(step, $state.snapshot(values)));
								}}
							>
								{#each step.fields as field (field.id)}
									<label class="flex flex-col gap-1 text-xs font-semibold">
										{field.name}
										{#if field.options?.length}
											<select class="field" bind:value={values[field.id]} required>
												{#each field.options as option (option)}<option>{option}</option>{/each}
											</select>
										{:else}
											<input
												class="field"
												type={inputType(field.type)}
												bind:value={values[field.id]}
												autocomplete="off"
												required
											/>
										{/if}
										{#if field.description}
											<span class="font-normal muted">{field.description}</span>
										{/if}
									</label>
								{/each}
								<button class="btn-primary self-start" disabled={busy}>Continue</button>
							</form>
						{:else if step.type === 'complete'}
							<p class="text-sm font-semibold">
								Signed in. Messages arrive over the next few minutes.
							</p>
						{:else}
							<p class="text-sm muted">
								This network's sign-in cannot be done here. Use mautrix-manager.
							</p>
						{/if}
						<button class="-ml-2 btn-quiet" onclick={stop}>
							{step.type === 'complete' ? 'Done' : 'Cancel'}
						</button>
					</div>
				{:else}
					<ul class="flex flex-col gap-2">
						{#each bridge.flows as flow (flow.id)}
							<li class="flex items-center gap-3">
								<button
									class="btn shrink-0"
									disabled={busy}
									onclick={() => begin(bridge.network, flow.id)}
								>
									{flow.name}
								</button>
								<span class="text-xs text-pretty muted">{flow.description}</span>
							</li>
						{/each}
					</ul>
					{#if bridge.flows.some((flow) => flow.id === 'phone')}
						<p class="mt-2 text-xs muted">
							On the phone you are signing in? Use the code: a phone cannot scan its own screen.
						</p>
					{/if}
				{/if}
			{/if}
		</SectionCard>
	{/each}
</section>

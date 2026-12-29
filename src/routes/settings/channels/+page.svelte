<script lang="ts">
	import { onMount } from 'svelte';
	import BeeperConnect from '#lib/BeeperConnect.svelte';
	import {
		askHealth,
		channelState,
		isPaused,
		switchChannel,
		type Health,
		type HealthAccount
	} from '#lib/channels.svelte.ts';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import MatrixConnect from '#lib/MatrixConnect.svelte';
	import MessageSource from '#lib/MessageSource.svelte';
	import { loadSource, messageSource } from '#lib/messageSource.svelte.ts';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import { channelChip } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import type { Channel } from '#lib/types.ts';
	import { dismissUndo, offerUndo } from '#lib/undo.svelte.ts';

	let problem = $state('');
	let health = $state<Health>();
	let unreachable = $state(false);
	let saving = $state<Record<string, boolean>>({});

	async function look() {
		try {
			health = await askHealth();
			unreachable = false;
			if (health.beeper.state === 'ok') channelState.trouble = undefined;
			if (health.channels.length) {
				channelState.available = health.channels.map((c) => c.channel);
			}
		} catch {
			unreachable = true;
		}
	}

	onMount(() => {
		look();
		const timer = setInterval(() => {
			if (!document.hidden) void look();
		}, 30_000);
		const onVisible = () => {
			if (!document.hidden) void look();
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => {
			clearInterval(timer);
			document.removeEventListener('visibilitychange', onVisible);
		};
	});

	const source = $derived(messageSource.status?.source);

	/** Connecting or disconnecting Beeper also changes what its card above says. */
	async function changed() {
		await Promise.all([look(), loadSource()]);
	}

	async function change(channel: Channel, on: boolean) {
		if (saving[channel]) return;
		problem = '';
		saving = { ...saving, [channel]: true };
		try {
			if (!(await switchChannel(channel, on))) {
				problem = 'That did not save. Nothing was changed. Try again in a moment.';
			} else {
				if (!on) offerUndo(`${channel} paused.`, () => void change(channel, true));
				else dismissUndo();
				await look();
			}
		} finally {
			const next = { ...saving };
			delete next[channel];
			saving = next;
		}
	}

	/** Spelled-out age for the status line. */
	function since(at: Date) {
		const minutes = Math.floor((Date.now() - at.getTime()) / 60_000);
		if (minutes < 1) return 'Last read just now';
		if (minutes < 60) return `Last read ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} ago`;
		const hours = Math.floor(minutes / 60);
		return hours < 48
			? `Last read ${hours} ${hours === 1 ? 'hour' : 'hours'} ago`
			: 'Last read days ago';
	}

	const channels = $derived(health?.channels ?? []);
	const loadingChannels = $derived(!health && !unreachable);
	const lastReadLabel = $derived(health?.lastReadAt ? since(health.lastReadAt) : undefined);

	const accountsByChannel = $derived.by(() => {
		const grouped = new Map<Channel, HealthAccount[]>();
		for (const account of health?.accounts ?? []) {
			const list = grouped.get(account.channel);
			if (list) list.push(account);
			else grouped.set(account.channel, [account]);
		}
		return grouped;
	});

	function networkHint(channel: Channel) {
		const accounts = accountsByChannel.get(channel) ?? [];
		const labels = [
			...new Set(
				accounts
					.map((a) => a.network.trim())
					.filter((n) => n && n.toLowerCase() !== channel.toLowerCase())
			)
		];
		return labels.join(', ');
	}

	const needsYou = (row: Health['channels'][number]) =>
		!isPaused(row.channel) && row.state === 'attention';

	const activeCount = $derived(channels.filter((c) => !isPaused(c.channel)).length);
</script>

<section class="max-w-2xl space-y-4">
	<div>
		<h2 class="text-lg font-extrabold tracking-tight text-balance">Channels</h2>
		<p class="mt-1 text-xs leading-relaxed text-pretty muted">
			Choose which networks Yapiba reads and sends on. Pausing a channel keeps your history and
			changes nothing at its source.
		</p>
	</div>

	<SectionCard title="Message source" headingLevel="h3">
		<MessageSource {health} onSwitch={look} />
		{#if health?.feed && health.feed.state !== 'off'}
			<p class="mt-2.5 flex items-start gap-1.5 text-xs" role="status">
				<span
					aria-hidden="true"
					class={[
						'mt-1.5 size-1.5 shrink-0 rounded-full',
						health.feed.state === 'listening'
							? 'bg-emerald-500'
							: health.feed.state === 'trouble'
								? 'bg-amber-500'
								: 'bg-slate-400 motion-safe:animate-pulse'
					]}
				></span>
				<span class="muted">
					{#if health.feed.state === 'listening'}
						Live updates on. New messages show as they arrive.
					{:else if health.feed.state === 'trouble'}
						Live updates are not working, so messages are checked every 3 minutes.
						{health.feed.reason}
					{:else}
						Connecting live updates…
					{/if}
				</span>
			</p>
		{/if}
	</SectionCard>

	{#if source === 'matrix'}
		<MatrixConnect {health} {lastReadLabel} onChange={look} />
	{:else if source === 'beeper' || messageSource.unreachable}
		<BeeperConnect {health} {unreachable} {lastReadLabel} onChange={changed} />
	{/if}

	{#if problem}
		<p
			role="alert"
			class="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-rose-300"
		>
			{problem}
		</p>
	{/if}

	<SectionCard
		title="Connected networks"
		headingLevel="h3"
		badge={channels.length ? `${activeCount} of ${channels.length} on` : undefined}
	>
		{#if loadingChannels}
			<ul class="-mx-3.5 -my-3 divide-y divide-hairline" aria-label="Loading channels">
				{#each [0, 1, 2] as item (item)}
					<li class="flex items-center gap-3 px-3.5 py-3">
						<span class="size-8 shrink-0 rounded-lg bg-slate-500/15 motion-safe:animate-pulse"
						></span>
						<div class="min-w-0 flex-1 space-y-1.5">
							<div class="h-3.5 w-28 rounded bg-slate-500/15 motion-safe:animate-pulse"></div>
							<div class="h-2.5 w-20 rounded bg-slate-500/10 motion-safe:animate-pulse"></div>
						</div>
						<span class="h-5 w-9 shrink-0 rounded-full bg-slate-500/15 motion-safe:animate-pulse"
						></span>
					</li>
				{/each}
			</ul>
		{:else if channels.length}
			<ul class="-mx-3.5 -my-3 divide-y divide-hairline" aria-label="Channels">
				{#each channels as row (row.channel)}
					{@const paused = isPaused(row.channel)}
					{@const accounts = accountsByChannel.get(row.channel) ?? []}
					{@const hint = networkHint(row.channel)}
					{@const isSaving = !!saving[row.channel]}
					<li
						class="flex items-center gap-3 px-3.5 py-3 transition-colors duration-150 hover:bg-slate-500/[0.03] motion-reduce:transition-none dark:hover:bg-white/[0.02]"
					>
						<span
							aria-hidden="true"
							class={[
								'flex size-8 shrink-0 items-center justify-center rounded-lg transition-[filter,opacity] duration-150 motion-reduce:transition-none [&_svg]:size-4',
								channelChip(row.channel),
								paused && 'saturate-50'
							]}
						>
							<ChannelIcon channel={row.channel} bare />
						</span>

						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
								<span
									class={[
										'text-sm font-semibold transition-colors duration-150 motion-reduce:transition-none',
										paused && 'muted'
									]}
								>
									{row.channel}
								</span>
								{#if hint}
									<span class="text-xs muted">{hint}</span>
								{/if}
								{#if accounts.length > 1}
									<span
										class="chip bg-slate-500/10 text-slate-600 tabular-nums dark:text-slate-300"
									>
										{accounts.length} accounts
									</span>
								{/if}
								{#if needsYou(row)}
									<span
										class="chip bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/25 ring-inset dark:text-amber-300"
									>
										Needs attention
									</span>
								{/if}
							</div>

							<p class="mt-0.5 flex items-center gap-1.5 text-xs">
								{#if paused}
									<span class="muted">Paused. Nothing is read or sent here.</span>
								{:else if row.state === 'ok'}
									<span aria-hidden="true" class="size-1.5 shrink-0 rounded-full bg-emerald-500"
									></span>
									<span class="font-medium text-emerald-700 dark:text-emerald-400">Connected</span>
								{:else if row.state === 'working'}
									<span
										aria-hidden="true"
										class="size-1.5 shrink-0 rounded-full bg-sky-500 motion-safe:animate-pulse"
									></span>
									<span class="text-sky-700 dark:text-sky-400">{row.text}</span>
								{:else if row.state === 'attention'}
									<span class="font-medium text-amber-700 dark:text-amber-300">{row.text}</span>
								{:else if row.state === 'missing'}
									<span class="muted">{row.text}</span>
								{:else}
									<span class="muted">
										{sync.sample ? 'Practice channel' : 'Status unavailable'}
									</span>
								{/if}
							</p>
						</div>
						<Switch
							checked={!paused}
							label="{row.channel} {paused ? 'is paused' : 'is on'}"
							disabled={isSaving}
							onchange={() => change(row.channel, paused)}
						/>
					</li>
				{/each}
			</ul>
		{:else}
			<p class="text-xs leading-relaxed text-pretty muted">
				No networks connected yet. Once your messages are connected, they will appear here.
			</p>
		{/if}
	</SectionCard>
</section>

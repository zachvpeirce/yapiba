<!--
	Beeper or Matrix, side by side, with the one in use marked. Choosing the other says first what
	happens to what is already here. Used in Settings -> Channels and in first-run setup.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import type { Health } from '#lib/channels.svelte.ts';
	import {
		askSource,
		loadSource,
		messageSource,
		SOURCE_NAMES,
		type SourceId
	} from '#lib/messageSource.svelte.ts';

	let { health, onSwitch }: { health?: Health; onSwitch?: () => Promise<void> | void } = $props();

	/** The one asked for, while you read what it would change. */
	let asking = $state<SourceId>();
	let busy = $state(false);
	let problem = $state('');

	const status = $derived(messageSource.status);

	const SOURCES: { id: SourceId; about: string }[] = [
		{ id: 'beeper', about: 'The simpler one. Add your networks in Beeper.' },
		{ id: 'matrix', about: 'Open source. Your own server and bridges.' }
	];

	onMount(() => {
		void loadSource();
	});

	/** How one is doing, in a few words. */
	function summary(id: SourceId) {
		if (!status) return '';
		if (status.sample) return 'Off with practice data';
		const connected = id === 'beeper' ? status.beeper.connected : status.matrix.connected;
		if (!connected) return 'Not connected';
		if (id !== status.source) return 'Set up';
		if (id === 'matrix' && status.matrix.problem) return 'Needs attention';
		const found = health?.beeper.state;
		if (found === 'token') return 'Needs sign-in';
		if (found === 'down') return 'Not answering';
		if (found === 'trouble') return 'Needs attention';
		return 'Connected';
	}

	const fine = (words: string) => words === 'Connected';
	const amber = (words: string) => words.startsWith('Needs') || words === 'Not answering';

	function pick(id: SourceId) {
		if (!status || status.sample || busy || id === status.source) {
			asking = undefined;
			return;
		}
		problem = '';
		const current = status.source === 'beeper' ? status.beeper : status.matrix;
		// With nothing connected and nothing stored, there is nothing to say first.
		if (!current.connected && !status.leaving.chats) void change(id);
		else asking = id;
	}

	async function change(id: SourceId) {
		busy = true;
		try {
			await askSource({ action: 'choose', source: id });
			asking = undefined;
			await onSwitch?.();
		} catch (error) {
			problem = (error as Error).message;
		} finally {
			busy = false;
		}
	}

	const chats = (n: number) => (n === 1 ? '1 chat' : `${n} chats`);
</script>

{#if messageSource.unreachable && !status}
	<p class="text-xs muted">
		Could not check the message source.
		<button class="btn-quiet" onclick={loadSource}>Try again</button>
	</p>
{:else}
	<div class="grid grid-cols-2 gap-2" role="group" aria-label="Message source">
		{#each SOURCES as source (source.id)}
			{@const used = status?.source === source.id}
			{@const words = summary(source.id)}
			<button
				type="button"
				class={[
					'flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-lg border p-3 text-left disabled:cursor-default',
					used ? 'border-blue-500 bg-blue-500/[0.07]' : 'border-hairline hover:bg-slate-500/[0.06]'
				]}
				aria-pressed={used}
				disabled={!status || busy}
				onclick={() => pick(source.id)}
			>
				<span class="flex w-full flex-wrap items-center justify-between gap-1">
					<span class="text-sm font-bold">{SOURCE_NAMES[source.id]}</span>
					{#if used}
						<span class="chip bg-blue-600 text-white">In use</span>
					{/if}
				</span>
				<span class="text-xs text-pretty muted">{source.about}</span>
				<span class="mt-auto flex items-center gap-1.5 pt-1 text-xs font-medium">
					<span
						aria-hidden="true"
						class={[
							'size-1.5 shrink-0 rounded-full',
							fine(words) ? 'bg-emerald-500' : amber(words) ? 'bg-amber-500' : 'bg-slate-400'
						]}
					></span>
					{words || 'Checking…'}
				</span>
			</button>
		{/each}
	</div>

	{#if asking && status}
		{@const from = SOURCE_NAMES[status.source]}
		{@const to = SOURCE_NAMES[asking]}
		{@const sends = asking === 'matrix' && status.matrix.sendOn}
		<div
			class="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/[0.07] p-3"
			role="alertdialog"
			aria-labelledby="switch-title"
		>
			<p id="switch-title" class="text-sm font-bold">Use {to} instead of {from}?</p>
			<ul class="mt-1.5 list-disc space-y-1 pl-4 text-xs leading-relaxed text-pretty">
				{#if status.leaving.chats}
					<li>
						{chats(status.leaving.chats)} from {from} stay here with their history. They stop updating,
						and you cannot reply, react or open their files until you switch back.
					</li>
					<li>
						{to} chats are added beside them. One person may then have a chat from each, and recent messages
						can appear twice.
					</li>
				{:else}
					<li>Yapiba stops reading {from}. Nothing here is deleted.</li>
				{/if}
				{#if status.leaving.scheduled}
					<li>
						{status.leaving.scheduled === 1
							? '1 scheduled message'
							: `${status.leaving.scheduled} scheduled messages`} there will not be sent. Each waits for
						you to decide.
					</li>
				{/if}
				<li>
					{#if asking === 'matrix'}
						Sending on Matrix {sends ? 'is already switched on.' : 'is off until you switch it on.'}
					{:else}
						Sending follows Beeper’s own switch.
					{/if}
				</li>
			</ul>
			<div class="mt-2.5 flex flex-wrap justify-end gap-2">
				<button
					type="button"
					class="btn-quiet"
					disabled={busy}
					onclick={() => (asking = undefined)}
				>
					Keep {from}
				</button>
				<button type="button" class="btn-primary" disabled={busy} onclick={() => change(asking!)}>
					Use {to}
				</button>
			</div>
		</div>
	{/if}

	{#if problem}
		<p role="alert" class="mt-2 text-xs font-semibold text-rose-700 dark:text-rose-300">
			{problem}
		</p>
	{/if}
{/if}

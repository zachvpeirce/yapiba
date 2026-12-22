<!-- One change to every old chat at once: what a backfill brings in. -->
<script lang="ts">
	import { AGES, type Tidy } from '#lib/inbox.ts';
	import { askTidyCounts, fresh } from '#lib/messages.svelte.ts';
	import { tidyOld } from '#lib/store.svelte.ts';

	let { ondone }: { ondone: () => void } = $props();

	let days = $state<(typeof AGES)[number]>(90);
	let counts = $state.raw<Record<Tidy, number>>();
	let failed = $state(false);
	let busy = $state(false);

	const ages = { 30: '1 month', 90: '3 months', 365: '1 year' };
	const actions: [Tidy, string][] = [
		['noReply', 'No reply needed'],
		['read', 'Mark read']
	];

	async function refreshCounts() {
		try {
			counts = await askTidyCounts(days);
			failed = false;
		} catch {
			failed = true;
		}
	}

	// Says how many each button would change before you tap it.
	$effect(() => {
		const asked = days;
		void fresh.tick;
		askTidyCounts(asked)
			.then((got) => asked === days && ((counts = got), (failed = false)))
			.catch(() => (failed = true));
	});

	async function run(action: Tidy) {
		busy = true;
		try {
			await tidyOld(action, days);
			ondone();
		} catch {
			failed = true;
		} finally {
			busy = false;
		}
	}
</script>

<!-- Folded away: it changes chats you have not ticked, so you open it on purpose. -->
<details class="mt-2 border-t border-slate-200 pt-2 dark:border-slate-800">
	<summary class="cursor-pointer text-xs font-bold">Tidy old chats</summary>
	<label class="mt-2 flex items-center gap-2 text-xs">
		Every chat quiet for
		<select bind:value={days} class="field !py-1" onchange={() => (counts = undefined)}>
			{#each AGES as age (age)}<option value={age}>{ages[age]}</option>{/each}
		</select>
	</label>
	<div class="mt-1.5 grid grid-cols-2 gap-1">
		{#each actions as [action, label] (action)}
			<button class="btn" disabled={busy || !counts?.[action]} onclick={() => run(action)}>
				{label}{counts ? ` (${counts[action]})` : ''}
			</button>
		{/each}
	</div>
	{#if failed}
		<p class="mt-1 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400" role="status">
			<span>Could not update old chats. Check your connection.</span>
			<button type="button" class="btn-quiet min-h-7 px-2" onclick={refreshCounts}>
				Try again
			</button>
		</p>
	{/if}
</details>

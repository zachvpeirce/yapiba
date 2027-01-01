<!-- Which rule made this and when, linking to the run while it is kept. -->
<script lang="ts">
	import { timeZone } from '#lib/general.ts';
	import { runHref } from '#lib/links.ts';
	import type { Origin } from '#lib/types.ts';

	let {
		origin,
		ruleId,
		verb = 'Added'
	}: { origin?: Origin; ruleId?: string; verb?: string } = $props();

	// Runs are pruned, and go with their rule. Only say so once the server has.
	let gone = $state(false);
	$effect(() => {
		gone = false;
		if (!origin || !ruleId) return;
		fetch(`/api/rules/${encodeURIComponent(ruleId)}/runs?run=${encodeURIComponent(origin.runId)}`)
			.then((res) => (res.ok ? res.json() : undefined))
			.then((body) => (gone = !!body && !body.run))
			.catch(() => {});
	});

	const when = $derived(
		origin?.at.toLocaleString('en-US', {
			timeZone: timeZone(),
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		})
	);
</script>

<p class="text-[11px] muted">
	{#if origin && ruleId && !gone}
		<a
			class="font-semibold text-blue-600 underline underline-offset-2 dark:text-blue-400"
			href={runHref(ruleId, origin.runId)}
		>
			{verb} by {origin.ruleName} · {when}
		</a>
	{:else if origin}
		{verb} by {origin.ruleName} · {when} · run details no longer kept
	{:else}
		{verb} by a rule · run details no longer kept
	{/if}
</p>

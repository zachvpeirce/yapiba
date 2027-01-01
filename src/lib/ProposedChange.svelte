<!--
	The before and after of a proposed local agent or settings change. Tells the card whether it
	could be shown, since Apply waits for that.
-->
<script lang="ts">
	import {
		agentRows,
		settingsRows,
		type ChangeRow,
		type ProposedAgent,
		type ProposedSettings
	} from '#lib/proposedChange.ts';

	let {
		kind,
		changeJson,
		open,
		onready
	}: {
		kind: 'local-agent' | 'settings';
		changeJson: string;
		/** A closed proposal has no "before" worth showing. */
		open: boolean;
		onready: (ready: boolean) => void;
	} = $props();

	let rows = $state<ChangeRow[]>();
	let problem = $state('');

	async function get(path: string) {
		const response = await fetch(path);
		if (!response.ok) throw new Error(path);
		return response.json();
	}

	async function read() {
		const change = JSON.parse(changeJson);
		if (kind === 'settings')
			return settingsRows(change as ProposedSettings, await get('/api/settings'));
		const [{ localAgents }, { providers }] = await Promise.all([
			get('/api/local-agents'),
			get('/api/providers')
		]);
		return agentRows(change as ProposedAgent, localAgents, providers);
	}

	$effect(() => {
		onready(false);
		read().then(
			(found) => {
				rows = found;
				problem = found ? '' : 'What this would change is gone.';
				onready(!!found);
			},
			() => (problem = 'Could not load the change. Try again in a moment.')
		);
	});
</script>

{#if problem}
	<p class="font-semibold text-rose-600 dark:text-rose-400" role="alert">{problem}</p>
{:else if !rows}
	<p class="muted">Loading…</p>
{:else}
	<dl class="max-h-96 space-y-2.5 overflow-auto">
		<!-- Two devices may share a name, so a label is not a key. -->
		{#each rows as row, i (i)}
			<div>
				<dt class="text-[10px] font-bold tracking-wider muted uppercase">{row.label}</dt>
				<dd class="mt-1 space-y-1">
					{#if open && row.before !== undefined && row.before !== row.after}
						<pre
							class="rounded bg-rose-500/10 px-1.5 py-1 font-sans break-words whitespace-pre-wrap text-rose-700 line-through dark:text-rose-300"><span
								class="sr-only"
								>Before: </span>{row.before}</pre>
					{/if}
					<pre
						class="rounded bg-emerald-500/12 px-1.5 py-1 font-sans break-words whitespace-pre-wrap text-emerald-800 dark:text-emerald-300"><span
							class="sr-only"
							>After: </span>{row.after}</pre>
				</dd>
			</div>
		{/each}
	</dl>
{/if}

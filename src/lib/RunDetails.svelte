<!-- One run, opened: what set it off, each step, what the agents read and answered. -->
<script lang="ts">
	import MessageLines from '#lib/MessageLines.svelte';
	import type { DecisionScore } from '#lib/automations/runs.ts';
	import { timeZone } from '#lib/general.ts';
	import { chatHref } from '#lib/links.ts';
	import { askQuoted } from '#lib/messages.svelte.ts';
	import type { RunView } from '#lib/server/automations/store.ts';
	import type { Message } from '#lib/types.ts';

	/** As it arrives: dates are text. */
	type Run = Omit<RunView, 'startedAt' | 'finishedAt'> & { startedAt: string };

	let { run }: { run: Run } = $props();

	const steps = $derived(run.stepsTrace);
	const refs = $derived(steps.flatMap((s) => s.read?.messages ?? []));

	let found = $state.raw<Message[]>();
	let failed = $state(false);
	$effect(() => {
		if (!refs.length) return;
		askQuoted(refs)
			.then((got) => (found = got.messages))
			.catch(() => (failed = true));
	});

	const when = (iso: string) =>
		new Date(iso).toLocaleString('en-US', {
			timeZone: timeZone(),
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});

	const number = (n: number) => String(Math.round(n * 1000) / 1000);
	const scoreText = (s: DecisionScore) =>
		typeof s.value === 'number'
			? number(s.value)
			: Object.entries(s.value)
					.map(([option, n]) => `${option} ${number(n)}`)
					.join(' · ');
	const readOf = (step: (typeof steps)[number]) => {
		const ids = new Set(step.read?.messages.map((r) => `${r.conversationId} ${r.id}`));
		return found?.filter((m) => ids.has(`${m.conversationId} ${m.id}`)) ?? [];
	};
	const why = $derived(
		run.error ?? steps.find((s) => s.status === 'stopped')?.summary ?? undefined
	);
</script>

<div class="mt-2 space-y-2 rounded-lg border border-hairline surface-panel p-2.5">
	<dl class="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1">
		<dt class="eyebrow">Trigger</dt>
		<dd class="break-words">
			<span class="font-mono text-[11px]">{run.triggerKind}</span>
			{#if run.reason}<span class="muted"> · {run.reason}</span>{/if}
		</dd>
		<dt class="eyebrow">Target</dt>
		<dd class="break-words">
			{#if run.targetKind === 'conversation' && run.targetId}
				<a class="text-blue-600 underline dark:text-blue-400" href={chatHref(run.targetId)}>
					{run.targetLabel || 'Chat'}
				</a>
			{:else}
				{run.targetLabel || 'Everything'}
			{/if}
			<span class="muted"> · {run.targetKind}</span>
		</dd>
		{#if why}
			<dt class="eyebrow">Stopped</dt>
			<dd class="break-words">{why}</dd>
		{/if}
	</dl>

	<ol class="space-y-2 border-t border-hairline pt-2">
		{#each steps as step (step.index)}
			<li class="space-y-1">
				<p class="flex flex-wrap items-baseline gap-x-2">
					<span class="font-mono text-[11px] font-semibold">
						{step.action}{step.id ? ` (${step.id})` : ''}
					</span>
					<span class="text-[11px] muted">
						{step.status}{step.durationMs > 0 ? ` · ${step.durationMs}ms` : ''}
					</span>
				</p>
				{#if step.condition}
					<p class="font-mono text-[10px] break-all muted">if {step.condition}</p>
				{/if}
				{#if step.agent}
					<p class="text-[11px] muted">{step.agent.name} · {step.agent.model}</p>
				{:else if step.summary && step.status !== 'stopped'}
					<p class="text-[11px] break-words">{step.summary}</p>
				{/if}
				{#if step.error}
					<p class="text-[11px] break-words text-rose-600 dark:text-rose-400">{step.error}</p>
				{/if}
				{#if step.scores?.length}
					<ul class="space-y-0.5 text-[11px]">
						{#each step.scores as s (s.key)}
							<li class="flex flex-wrap gap-x-2">
								<span class="font-mono">{s.key}</span>
								<strong class="tabular-nums">{scoreText(s)}</strong>
								{#each s.thresholds as t, i (i)}
									<span class="muted tabular-nums">
										rule checks {t.option ? `${t.option} ` : ''}{t.op}
										{t.value}
									</span>
								{/each}
							</li>
						{/each}
					</ul>
				{/if}
				{#if step.output}
					<dl class="rounded-md bg-slate-500/8 px-2 py-1.5 text-[11px]">
						{#each Object.entries(step.output) as [key, value] (key)}
							<div class="flex gap-2">
								<dt class="shrink-0 font-mono muted">{key}</dt>
								<dd class="min-w-0 break-words whitespace-pre-wrap">{String(value)}</dd>
							</div>
						{/each}
					</dl>
				{/if}
				{#if step.read}
					<details class="text-[11px]">
						<summary class="cursor-pointer muted">
							Read {step.read.messages.length}
							{step.read.messages.length === 1 ? 'message' : 'messages'}, {when(step.read.from)} to {when(
								step.read.to
							)}
						</summary>
						<div class="mt-1.5">
							{#if found}
								<MessageLines messages={readOf(step)} />
								{#if readOf(step).length < step.read.messages.length}
									<p class="mt-1 muted">Some of these messages are no longer here.</p>
								{/if}
							{:else}
								<p class="muted">{failed ? 'Could not load them.' : 'Loading…'}</p>
							{/if}
						</div>
					</details>
				{/if}
			</li>
		{:else}
			<li class="muted">No steps ran.</li>
		{/each}
	</ol>
</div>

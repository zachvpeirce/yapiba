<!--
	Displays a stored MCP agent proposal (task.type === 'proposal' && task.proposal).
	Nothing changes until the user taps Apply; Decline closes it as "won't do". Both offer Undo.
-->
<script lang="ts">
	import ProposedChange from '#lib/ProposedChange.svelte';
	import RichText from '#lib/RichText.svelte';
	import RuleOrigin from '#lib/RuleOrigin.svelte';
	import { parseAutomationYaml, summarizeAutomation } from '#lib/automations/index.ts';
	import { taskHref } from '#lib/links.ts';
	import { isClosed } from '#lib/rules.ts';
	import { applyTask, data, setStatus } from '#lib/store.svelte.ts';
	import { reread } from '#lib/sync.svelte.ts';
	import { TYPE, TYPE_CHIP } from '#lib/style.ts';
	import type { Person, Task } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		task,
		who,
		compact = false,
		showTitle = false,
		ondone
	}: {
		task: Task;
		who?: Person;
		compact?: boolean;
		showTitle?: boolean;
		ondone?: () => void;
	} = $props();

	const proposal = $derived(task.proposal);
	const parsedRule = $derived(
		proposal?.kind === 'rule' && proposal.ruleYaml ? parseAutomationYaml(proposal.ruleYaml) : null
	);
	let applyingRule = $state(false);
	let ruleError = $state('');
	/** The before and after is on screen. */
	let seen = $state(false);
	const change = $derived(
		(proposal?.kind === 'local-agent' || proposal?.kind === 'settings') && proposal.changeJson
			? { kind: proposal.kind, json: proposal.changeJson }
			: undefined
	);

	const send = (path: string, method: string, body?: object) =>
		fetch(path, {
			method,
			headers: body ? { 'content-type': 'application/json' } : undefined,
			body: body ? JSON.stringify(body) : undefined
		});

	/** A local agent or settings change is made by the server, which checks it again. */
	async function applyChange(kind: 'local-agent' | 'settings', json: string) {
		applyingRule = true;
		ruleError = '';
		try {
			const by = proposal!.by;
			const proposed = JSON.parse(json);
			const res =
				kind === 'settings'
					? await send('/api/settings/apply', 'POST', proposed)
					: await send('/api/local-agents/apply', 'POST', { change: proposed, by });
			const answer = await res.json().catch(() => null);
			if (!res.ok) {
				ruleError = answer?.message || 'Could not apply it. Nothing was changed.';
				return;
			}
			const undo =
				kind === 'settings'
					? answer.undo && (() => send('/api/settings/apply', 'POST', answer.undo))
					: proposed.agentId
						? answer.undo &&
							(() => send('/api/local-agents/apply', 'POST', { change: answer.undo }))
						: () => send(`/api/local-agents/${answer.id}`, 'DELETE');
			const before = { status: task.status, snoozedUntil: task.snoozedUntil };
			const id = task.id;
			setStatus(id, 'done');
			if (undo)
				offerUndo('Applied', () => {
					const found = data.tasks.find((t) => t.id === id);
					if (found) Object.assign(found, before);
					void undo().then(reread);
				});
			ondone?.();
			await reread();
		} finally {
			applyingRule = false;
		}
	}

	async function apply() {
		if (change) return applyChange(change.kind, change.json);
		if (proposal?.kind === 'rule' && proposal.ruleYaml) {
			applyingRule = true;
			ruleError = '';
			try {
				const targetUrl = proposal.ruleId ? `/api/rules/${proposal.ruleId}` : '/api/rules';
				const method = proposal.ruleId ? 'PATCH' : 'POST';
				const res = await fetch(targetUrl, {
					method,
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ yaml: proposal.ruleYaml, enabled: false })
				});
				if (!res.ok) {
					ruleError = 'Could not save proposed rule.';
					return;
				}
				const before = { status: task.status, snoozedUntil: task.snoozedUntil };
				const id = task.id;
				setStatus(id, 'done');
				offerUndo('Rule saved (switched off in Settings → Rules)', () => {
					const found = data.tasks.find((t) => t.id === id);
					if (found) Object.assign(found, before);
				});
				ondone?.();
			} finally {
				applyingRule = false;
			}
			return;
		}
		const undo = applyTask(task.id);
		if (!undo) return;
		offerUndo('Applied', undo);
		ondone?.();
	}

	function decline() {
		const id = task.id;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		setStatus(id, 'wont-do');
		offerUndo('Declined proposal', () => {
			const found = data.tasks.find((t) => t.id === id);
			if (found) Object.assign(found, before);
		});
		ondone?.();
	}
</script>

{#if proposal}
	<section
		class={[
			'rounded-xl border border-teal-500/30 bg-teal-500/6 dark:border-teal-400/25 dark:bg-teal-500/10',
			compact ? 'p-2.5' : 'p-3'
		]}
		role="group"
		aria-label="Proposal from {proposal.by}"
	>
		<div class="flex flex-wrap items-center gap-1.5">
			<span class="chip {TYPE_CHIP}">{TYPE.proposal}</span>
			<span class="eyebrow !text-teal-700 dark:!text-teal-300">
				Proposed by {proposal.by}
			</span>
		</div>

		<!-- The task panel shows these itself. -->
		{#if compact || showTitle}
			{#if task.origin}
				<div class="mt-1">
					<RuleOrigin origin={task.origin} ruleId={task.ruleId} verb="Proposed" />
				</div>
			{/if}
			{#if task.conversationId}
				<a
					class="mt-1 inline-block text-[11px] font-semibold text-blue-600 underline underline-offset-2 dark:text-blue-400"
					href={taskHref(task)}
				>
					Open chat
				</a>
			{/if}
		{/if}

		{#if showTitle}
			<p class="mt-1.5 text-xs font-bold">{task.title}</p>
			{#if task.reason}
				<p class="mt-0.5 text-[11px] leading-relaxed muted">
					<RichText text={task.reason} compactUrls />
				</p>
			{/if}
		{/if}

		<div class="mt-2 rounded-lg border border-hairline surface-panel px-2.5 py-2 text-xs">
			{#if proposal.kind === 'tier' && proposal.tier}
				<span class="block text-[10px] font-bold tracking-wider muted uppercase">
					Relationship tier
				</span>
				<div class="mt-1 flex flex-wrap items-center gap-1.5">
					{#if who}
						<span
							class="rounded bg-rose-500/10 px-1.5 py-px text-rose-700 line-through dark:text-rose-300"
						>
							{who.tier}
						</span>
						<span aria-hidden="true" class="muted">→</span>
					{/if}
					<span
						class="rounded bg-emerald-500/12 px-1.5 py-px font-semibold text-emerald-800 dark:text-emerald-300"
					>
						{proposal.tier}
					</span>
				</div>
			{:else if proposal.kind === 'note' && proposal.note}
				<span class="block text-[10px] font-bold tracking-wider muted uppercase">Add note</span>
				<div class="mt-1 flex items-start gap-1.5">
					<span
						class="mt-0.5 rounded bg-emerald-500/12 px-1 py-px font-mono text-[10px] font-bold text-emerald-700 dark:text-emerald-300"
					>
						+
					</span>
					<span class="min-w-0 flex-1 leading-snug">
						<RichText text={proposal.note} compactUrls />
					</span>
				</div>
			{:else if proposal.kind === 'rule' && proposal.ruleYaml}
				<span class="block text-[10px] font-bold tracking-wider muted uppercase">
					{proposal.ruleId ? 'Update automation rule' : 'New automation rule (starts off)'}
				</span>
				{#if parsedRule?.ok}
					<p class="mt-1 font-semibold">{summarizeAutomation(parsedRule.config)}</p>
				{/if}
				<pre
					class="mt-1.5 max-h-40 overflow-auto rounded-md border border-hairline bg-slate-50 p-2 font-mono text-[11px] leading-snug dark:bg-slate-950/70">{proposal.ruleYaml}</pre>
			{:else if change}
				<ProposedChange
					kind={change.kind}
					changeJson={change.json}
					open={!isClosed(task)}
					onready={(ready) => (seen = ready)}
				/>
			{:else}
				<span class="block text-[10px] font-bold tracking-wider muted uppercase">New task</span>
				<p class="mt-1 leading-snug">Becomes a task of yours.</p>
			{/if}
		</div>

		{#if ruleError}
			<p class="mt-1.5 text-[11px] font-semibold text-rose-600 dark:text-rose-400" role="alert">
				{ruleError}
			</p>
		{/if}

		<p class="mt-1.5 text-[11px] muted">Nothing changes until you tap Apply.</p>

		{#if !isClosed(task) && !task.archivedAt}
			<div class="mt-2.5 flex flex-wrap items-center gap-1.5">
				<button
					type="button"
					class="btn-primary min-h-7 pointer-coarse:min-h-10"
					disabled={applyingRule || (!!change && !seen)}
					onclick={apply}
				>
					{applyingRule ? 'Applying…' : '✓ Apply'}
				</button>
				<button type="button" class="btn-quiet min-h-7 pointer-coarse:min-h-10" onclick={decline}>
					Decline
				</button>
			</div>
		{/if}
	</section>
{/if}

<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import RunDetails from '#lib/RunDetails.svelte';
	import { outcomeText } from '#lib/automations/runs.ts';
	import { outcomeHref } from '#lib/links.ts';
	import type { RunView } from '#lib/server/automations/store.ts';
	import CopyButton from '#lib/CopyButton.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import {
		AUTOMATION_BLUEPRINTS,
		formatAutomationYaml,
		hasOutboundSendStep,
		parseAutomationYaml,
		type AutomationBlueprint
	} from '#lib/automations/index.ts';
	import { timeZone } from '#lib/general.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	type Rule = {
		id: string;
		name: string;
		enabled: boolean;
		yaml: string;
		triggerKinds: string[];
		summary: string;
		nextRunAt: string | null;
		lastRunAt: string | null;
		lastStatus: 'ok' | 'skipped' | 'error' | 'capped' | null;
		lastError: string | null;
	};

	/** As it arrives: dates are text. */
	type Run = Omit<RunView, 'startedAt' | 'finishedAt'> & { startedAt: string };

	type StepTrace = {
		index: number;
		id?: string;
		action: string;
		status: 'ok' | 'skipped' | 'stopped' | 'error';
		durationMs: number;
		summary?: string;
		error?: string;
	};

	type DryMatch = {
		targetKind: 'person' | 'conversation' | 'task' | 'sweep';
		targetId?: string;
		targetLabel: string;
		reason: string;
		status: 'ok' | 'skipped' | 'error' | 'capped';
		steps: StepTrace[];
		previews: string[];
		error?: string;
	};

	let rules = $state<Rule[]>([]);
	let loading = $state(true);
	let problem = $state('');
	let notice = $state('');
	let showBlueprints = $state(false);
	let showReference = $state(false);

	let editingId = $state<string | null>(null);
	let editorText = $state('');
	let savingId = $state<string | null>(null);

	let testingId = $state<string | null>(null);
	let testLiveAgents = $state(false);
	let testingBusy = $state(false);
	let testResults = $state<Record<string, DryMatch[]>>({});

	let runsId = $state<string | null>(null);
	let runsBusy = $state(false);
	let runsByRule = $state<Record<string, Run[]>>({});

	/** The run opened in full. */
	let openRunId = $state<string | null>(null);
	/** Asked for by a link, and since pruned. */
	let missingRun = $state(false);

	let runningNowId = $state<string | null>(null);

	const parsedEdit = $derived(editingId ? parseAutomationYaml(editorText) : null);

	function ruleSendsDirectly(yaml: string): boolean {
		const res = parseAutomationYaml(yaml);
		return res.ok && hasOutboundSendStep(res.config.steps);
	}

	async function call(path: string, method = 'GET', body?: object) {
		problem = '';
		const res = await fetch(path, {
			method,
			headers: body ? { 'content-type': 'application/json' } : undefined,
			body: body ? JSON.stringify(body) : undefined
		});
		if (!res.ok) {
			const err = (await res.json().catch(() => null)) as { message?: string } | null;
			problem = err?.message || 'That did not work. Nothing was changed.';
			return null;
		}
		return res.json();
	}

	async function load() {
		loading = true;
		const res = await call('/api/rules');
		if (res) rules = res.rules;
		loading = false;
	}
	onMount(async () => {
		await load();
		const rule = rules.find((r) => r.id === page.url.searchParams.get('rule'));
		const id = page.url.searchParams.get('run');
		if (!id) return;
		if (!rule) {
			missingRun = true;
			return;
		}
		await openRuns(rule);
		// It may be older than the ones listed.
		if (!runsByRule[rule.id]?.some((r) => r.id === id)) {
			const res = await call(`/api/rules/${rule.id}/runs?run=${encodeURIComponent(id)}`);
			if (res?.run) {
				runsByRule = { ...runsByRule, [rule.id]: [res.run, ...(runsByRule[rule.id] ?? [])] };
			} else missingRun = true;
		}
		openRunId = id;
		await tick();
		document.getElementById(`run-${id}`)?.scrollIntoView({ block: 'center' });
	});

	function openConfig(rule: Rule) {
		if (editingId === rule.id) {
			editingId = null;
			return;
		}
		editingId = rule.id;
		editorText = rule.yaml;
	}

	async function saveConfig(rule: Rule) {
		const check = parseAutomationYaml(editorText);
		if (!check.ok) return;
		savingId = rule.id;
		const res = await call(`/api/rules/${rule.id}`, 'PATCH', { yaml: editorText });
		savingId = null;
		if (res?.rule) {
			rules = rules.map((r) => (r.id === rule.id ? res.rule : r));
			if (testingId === rule.id) void runTest(res.rule);
		}
	}

	function formatEditor() {
		const check = parseAutomationYaml(editorText);
		if (check.ok) editorText = formatAutomationYaml(check.config);
	}

	async function toggleEnabled(rule: Rule) {
		const res = await call(`/api/rules/${rule.id}`, 'PATCH', { enabled: !rule.enabled });
		if (res?.rule) rules = rules.map((r) => (r.id === rule.id ? res.rule : r));
	}

	/** Somewhere to write or paste your own. It does nothing until you change it. */
	const BLANK = `name: New rule
on:
  kind: task.created
steps:
  - action: stop
`;

	async function addRule(yaml: string) {
		const res = await call('/api/rules', 'POST', { yaml, enabled: false });
		if (res?.rule) {
			rules = [res.rule, ...rules];
			showBlueprints = false;
			editingId = res.rule.id;
			editorText = res.rule.yaml;
			testingId = res.rule.id;
			void runTest(res.rule);
		}
	}

	async function removeRule(rule: Rule) {
		const backup = { yaml: rule.yaml, enabled: rule.enabled, id: rule.id };
		const res = await call(`/api/rules/${rule.id}`, 'DELETE');
		if (!res) return;
		rules = rules.filter((r) => r.id !== rule.id);
		if (editingId === rule.id) editingId = null;
		if (testingId === rule.id) testingId = null;
		if (runsId === rule.id) runsId = null;
		offerUndo(`Removed “${rule.name}”`, () => {
			void call('/api/rules', 'POST', backup).then((r) => {
				if (r?.rule) rules = [r.rule, ...rules];
			});
		});
	}

	async function runTest(rule: Rule) {
		testingId = rule.id;
		testingBusy = true;
		const useUnsaved = editingId === rule.id && parsedEdit?.ok;
		const res = await call(`/api/rules/${rule.id}/test`, 'POST', {
			...(useUnsaved && { yaml: editorText }),
			executeAgents: testLiveAgents
		});
		testingBusy = false;
		if (res?.matches) {
			testResults = { ...testResults, [rule.id]: res.matches };
		}
	}

	async function openRuns(rule: Rule) {
		if (runsId === rule.id) {
			runsId = null;
			return;
		}
		runsId = rule.id;
		runsBusy = true;
		const res = await call(`/api/rules/${rule.id}/runs`);
		runsBusy = false;
		if (res?.runs) runsByRule = { ...runsByRule, [rule.id]: res.runs };
	}

	async function runNow(rule: Rule) {
		runningNowId = rule.id;
		notice = '';
		const res = await call(`/api/rules/${rule.id}/run`, 'POST');
		runningNowId = null;
		if (res?.results) {
			const ok = res.results.filter((r: DryMatch) => r.status === 'ok').length;
			notice = `Ran “${rule.name}” · ${ok} ${ok === 1 ? 'target' : 'targets'} acted on.`;
			await load();
			if (runsId === rule.id) {
				const r2 = await call(`/api/rules/${rule.id}/runs`);
				if (r2?.runs) runsByRule = { ...runsByRule, [rule.id]: r2.runs };
			}
		}
	}

	const when = (iso: string | null) =>
		iso
			? new Date(iso).toLocaleString('en-US', {
					timeZone: timeZone(),
					month: 'short',
					day: 'numeric',
					hour: 'numeric',
					minute: '2-digit'
				})
			: '';

	const statusBadge = (status: string | null) =>
		status === 'ok'
			? 'bg-emerald-500/12 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300'
			: status === 'error'
				? 'bg-rose-500/12 text-rose-700 ring-rose-500/25 dark:text-rose-300'
				: 'bg-amber-500/12 text-amber-800 ring-amber-500/25 dark:text-amber-300';
</script>

<section class="max-w-3xl space-y-4">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h2 class="text-lg font-extrabold tracking-tight">Rules</h2>
			<p class="mt-1 text-xs leading-relaxed muted">
				Multi-step YAML automations with conditional logic and local agents. Rules can create or
				update tasks, update contacts, save proposals or drafts, and explicitly send or schedule
				messages.
			</p>
		</div>
		<button
			type="button"
			class={showBlueprints ? 'btn' : 'btn-primary'}
			aria-expanded={showBlueprints}
			onclick={() => (showBlueprints = !showBlueprints)}
		>
			{showBlueprints ? 'Close starter rules' : '+ Add rule'}
		</button>
	</div>

	{#if problem}
		<p
			role="alert"
			class="rounded-lg bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 ring-1 ring-rose-500/20 dark:text-rose-300"
		>
			{problem}
		</p>
	{/if}

	{#if notice}
		<p
			role="status"
			class="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-500/20 dark:text-emerald-300"
		>
			{notice}
		</p>
	{/if}

	<!-- MCP & Local Agents link bar -->
	<div class="flex flex-wrap items-center justify-between gap-2 card-subtle px-3.5 py-2.5 text-xs">
		<p class="min-w-0 flex-1 muted">
			<strong class="text-slate-800 dark:text-slate-200">Local agents & MCP:</strong>
			Configure OpenAI or decision-model agents in
			<a
				href={resolve('/settings/agents')}
				class="font-semibold text-blue-600 underline underline-offset-2 dark:text-blue-400"
			>
				Settings → Agents
			</a>
			to call from steps, or grant an MCP assistant
			<code class="font-mono text-[11px]">rules:propose</code>
			to draft rules for your approval.
		</p>
		<button
			type="button"
			class="btn-quiet !min-h-6 !px-2 text-[11px]"
			onclick={() => (showReference = !showReference)}
		>
			{showReference ? 'Hide YAML guide' : 'YAML guide'}
		</button>
	</div>

	{#if showReference}
		<SectionCard title="YAML reference" subtitle="Triggers, CEL conditions, and safe actions">
			<div class="grid gap-3 text-[11px] leading-relaxed sm:grid-cols-2">
				<div class="space-y-1">
					<p class="eyebrow">Triggers (on.kind)</p>
					<ul class="space-y-0.5 font-mono muted">
						<li>message.received (settle, maxWait) · message.sent</li>
						<li>conversation.unlinked · person.created/updated</li>
						<li>task.created · task.status_changed · task.snooze_expired</li>
						<li>contact.quiet · person.birthday_soon</li>
						<li>conversation.waiting · conversation.active</li>
						<li>task.expired · schedule.cron</li>
					</ul>
				</div>
				<div class="space-y-1">
					<p class="eyebrow">Steps (steps[].action)</p>
					<ul class="space-y-0.5 font-mono muted">
						<li>decision.ask · agent.run (local agents)</li>
						<li>branch (cases/else) · stop · set</li>
						<li>task.create · task.update · task.close · task.snooze/unsnooze</li>
						<li>person.update · person.note</li>
						<li>proposal.create · draft.save · conversation.flag</li>
						<li>message.send · message.schedule · message.react</li>
					</ul>
				</div>
				<div class="space-y-1 sm:col-span-2">
					<p class="eyebrow">Variables (CEL & Mustache)</p>
					<p class="font-mono muted">
						person.firstName, person.tier, person.labels · conversation.channel,
						conversation.unanswered · message.fromMe · steps.&lt;id&gt;.* · context.quietDays ·
						today.date
					</p>
				</div>
			</div>
		</SectionCard>
	{/if}

	{#if showBlueprints}
		<SectionCard
			title="Starter rules"
			subtitle="Added switched off so you can try one and tweak it before enabling"
		>
			<button type="button" class="mb-2 btn" onclick={() => addRule(BLANK)}>
				Blank rule: write or paste your own
			</button>
			<div class="grid gap-2 sm:grid-cols-2">
				{#each AUTOMATION_BLUEPRINTS as bp (bp.id)}
					<button
						type="button"
						class="flex cursor-pointer flex-col items-start gap-1 rounded-xl border border-hairline bg-slate-50/70 p-3 text-left transition-colors hover:border-blue-500/60 hover:bg-blue-500/5 dark:bg-slate-800/40"
						onclick={() => addRule(bp.yaml)}
					>
						<div class="flex w-full items-center justify-between gap-2">
							<span class="text-xs font-bold">{bp.name}</span>
							<span class="pill-clause text-[10px]">{bp.category}</span>
						</div>
						<span class="text-[11px] leading-snug muted">{bp.summary}</span>
					</button>
				{/each}
			</div>
		</SectionCard>
	{/if}

	{#if missingRun}
		<p role="status" class="card-subtle px-3 py-2 text-xs muted">
			Those run details are no longer kept. Runs go after 30 days, or with their rule.
		</p>
	{/if}

	{#if loading}
		<div class="card p-6 text-center text-xs muted">Loading rules…</div>
	{:else}
		<div class="space-y-2.5">
			{#each rules as rule (rule.id)}
				{@const isTesting = testingId === rule.id}
				{@const isEditing = editingId === rule.id}
				{@const isRuns = runsId === rule.id}
				{@const matches = testResults[rule.id] ?? []}
				{@const runs = runsByRule[rule.id] ?? []}
				<section class="overflow-hidden card">
					<div class="flex flex-col gap-2.5 px-3.5 py-3 sm:flex-row sm:items-center sm:gap-3">
						<div class="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center">
							<span
								aria-hidden="true"
								class={[
									'mt-1.5 size-2 shrink-0 rounded-full sm:mt-0',
									rule.enabled ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'
								]}
							></span>
							<div class="min-w-0 flex-1">
								<div class="flex flex-wrap items-center gap-1.5">
									<h3 class="truncate text-sm font-bold">{rule.name}</h3>
									{#if ruleSendsDirectly(rule.yaml)}
										<span
											class="chip bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/30 ring-inset dark:text-amber-300"
										>
											Sends messages
										</span>
									{/if}
									{#if rule.lastStatus}
										<span class="chip ring-1 ring-inset {statusBadge(rule.lastStatus)}">
											{rule.lastStatus}
										</span>
									{/if}
									{#if rule.nextRunAt}
										<span class="pill-clause text-[10px] whitespace-nowrap">
											Next {when(rule.nextRunAt)}
										</span>
									{/if}
								</div>
								<p class="mt-0.5 text-xs leading-snug muted sm:truncate">{rule.summary}</p>
							</div>
						</div>
						<div class="flex shrink-0 items-center gap-1.5 pl-4 sm:pl-0">
							<button
								type="button"
								class="toggle !min-h-7 !px-2.5 text-xs"
								aria-pressed={isTesting}
								aria-expanded={isTesting}
								onclick={() => (isTesting ? (testingId = null) : runTest(rule))}
							>
								Test
							</button>
							<button
								type="button"
								class="toggle !min-h-7 !px-2.5 text-xs"
								aria-pressed={isEditing}
								aria-expanded={isEditing}
								onclick={() => openConfig(rule)}
							>
								YAML
							</button>
							<button
								type="button"
								class="toggle !min-h-7 !px-2.5 text-xs"
								aria-pressed={isRuns}
								aria-expanded={isRuns}
								onclick={() => openRuns(rule)}
							>
								Runs
							</button>
							<Switch
								checked={rule.enabled}
								label="{rule.name} {rule.enabled ? 'is on' : 'is off'}"
								class="ml-1"
								onchange={() => toggleEnabled(rule)}
							/>
						</div>
					</div>

					<!-- Server-side Dry-Run Drawer -->
					{#if isTesting}
						<div
							class="border-t border-hairline bg-blue-500/5 px-3.5 py-2.5 text-xs dark:bg-blue-500/8"
						>
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="font-bold text-blue-700 dark:text-blue-300">
									{#if testingBusy}
										Testing rule…
									{:else if matches.length}
										Dry run · Would match {matches.length}
										{matches.length === 1 ? 'item' : 'items'}
									{:else}
										Dry run · No items match right now
									{/if}
								</span>
								<div class="flex items-center gap-2">
									<label class="flex cursor-pointer items-center gap-1.5 text-[11px] muted">
										<input type="checkbox" bind:checked={testLiveAgents} />
										<span>Run local agents on top match</span>
									</label>
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										disabled={testingBusy}
										onclick={() => runTest(rule)}
									>
										Re-test
									</button>
								</div>
							</div>

							{#if matches.length}
								<ul class="mt-2 space-y-1.5">
									{#each matches as m, idx (idx)}
										<li
											class="space-y-1 rounded-lg border border-hairline surface-panel px-2.5 py-2"
										>
											<div class="flex flex-wrap items-baseline justify-between gap-2">
												{#if m.targetKind === 'person' && m.targetId}
													<a
														href={resolve('/people/[id]', { id: m.targetId })}
														class="font-semibold text-blue-600 hover:underline dark:text-blue-400"
													>
														{m.targetLabel}
													</a>
												{:else}
													<span class="font-semibold">{m.targetLabel}</span>
												{/if}
												<span class="text-[11px] muted">{m.reason}</span>
											</div>
											{#if m.previews.length}
												<ul class="space-y-0.5 text-[11px] text-slate-700 dark:text-slate-300">
													{#each m.previews as line, li (li)}
														<li>→ {line}</li>
													{/each}
												</ul>
											{/if}
											{#if m.error}
												<p class="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
													{m.error}
												</p>
											{/if}
										</li>
									{/each}
								</ul>
							{/if}
						</div>
					{/if}

					<!-- Recent Runs Trace Drawer -->
					{#if isRuns}
						<div
							class="border-t border-hairline bg-slate-50/50 px-3.5 py-2.5 text-xs dark:bg-slate-900/40"
						>
							<div class="flex items-center justify-between gap-2">
								<span class="eyebrow">Recent runs (kept 30 days)</span>
								<button
									type="button"
									class="btn-quiet !min-h-6 !px-2 text-[11px]"
									disabled={runningNowId === rule.id}
									onclick={() => runNow(rule)}
								>
									{runningNowId === rule.id ? 'Running…' : 'Run now'}
								</button>
							</div>
							{#if runsBusy}
								<p class="mt-2 muted">Loading run history…</p>
							{:else if runs.length}
								<ul class="mt-2 divide-y divide-slate-200/70 dark:divide-slate-800/80">
									{#each runs as run (run.id)}
										{@const outcomes = run.stepsTrace.flatMap((s) => s.outcomes ?? [])}
										{@const stopped = run.stepsTrace.find((s) => s.status === 'stopped')}
										{@const opened = openRunId === run.id}
										<li class="py-2" id="run-{run.id}">
											<div class="flex flex-wrap items-center gap-2">
												<span class="muted tabular-nums">{when(run.startedAt)}</span>
												<span class="font-semibold">{run.targetLabel || run.triggerKind}</span>
												<span class="chip ring-1 ring-inset {statusBadge(run.status)}">
													{run.status}
												</span>
												<button
													type="button"
													class="ml-auto toggle !min-h-6 !px-2 text-[11px] pointer-coarse:!min-h-9"
													aria-expanded={opened}
													aria-pressed={opened}
													onclick={() => (openRunId = opened ? null : run.id)}
												>
													Details
												</button>
											</div>
											{#if run.error}
												<p class="mt-1 text-[11px] text-rose-600 dark:text-rose-400">{run.error}</p>
											{/if}
											{#if outcomes.length}
												<ul class="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
													{#each outcomes as o, i (i)}
														{@const href = outcomeHref(o)}
														<li class="min-w-0">
															{#if href}
																<a
																	class="font-semibold break-words text-blue-600 underline underline-offset-2 dark:text-blue-400"
																	{href}
																>
																	{outcomeText(o)}{o.label ? `: ${o.label}` : ''}
																</a>
															{:else}
																{outcomeText(o)}
															{/if}
														</li>
													{/each}
												</ul>
											{:else if stopped?.summary}
												<p class="mt-1 text-[11px] muted">{stopped.summary}</p>
											{/if}
											{#if opened}<RunDetails {run} />{/if}
										</li>
									{/each}
								</ul>
							{:else}
								<p class="mt-1.5 muted">No runs recorded yet.</p>
							{/if}
						</div>
					{/if}

					<!-- Inline YAML Config Editor -->
					{#if isEditing}
						<div
							class="space-y-2 border-t border-hairline bg-slate-50/60 px-3.5 py-3 dark:bg-slate-900/50"
						>
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="eyebrow">Automation config (YAML)</span>
								<div class="flex items-center gap-1">
									<CopyButton value={editorText} label="Copy" compact />
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										disabled={!parsedEdit?.ok}
										onclick={formatEditor}
									>
										Format
									</button>
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										onclick={() => (editorText = rule.yaml)}
									>
										Reset
									</button>
								</div>
							</div>

							<textarea
								bind:value={editorText}
								rows="16"
								spellcheck="false"
								aria-label="Rule YAML configuration"
								class="w-full field font-mono text-xs leading-relaxed"></textarea>

							{#if parsedEdit && !parsedEdit.ok}
								<p
									role="alert"
									class="rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-500/20 dark:text-rose-300"
								>
									{parsedEdit.error}
								</p>
							{:else if parsedEdit?.ok && hasOutboundSendStep(parsedEdit.config.steps)}
								<p class="text-[11px] text-amber-700 dark:text-amber-300">
									Valid YAML & CEL · includes outbound message steps (respects channel toggles,
									doNotContact, and rate limits; skipped during Test dry-runs).
								</p>
							{:else}
								<p class="text-[11px] text-emerald-700 dark:text-emerald-400">Valid YAML & CEL.</p>
							{/if}

							<div class="flex flex-wrap items-center gap-2 pt-1">
								<button
									type="button"
									class="btn-primary !min-h-8"
									disabled={!parsedEdit?.ok || savingId === rule.id}
									onclick={() => saveConfig(rule)}
								>
									{savingId === rule.id ? 'Saving…' : 'Save YAML'}
								</button>
								<button
									type="button"
									class="btn !min-h-8"
									disabled={runningNowId === rule.id}
									onclick={() => runNow(rule)}
								>
									{runningNowId === rule.id ? 'Running…' : 'Run now'}
								</button>
								<button type="button" class="btn-quiet !min-h-8" onclick={() => (editingId = null)}>
									Close
								</button>
								<button
									type="button"
									class="ml-auto btn-quiet !min-h-8 hover:!text-rose-600 dark:hover:!text-rose-400"
									onclick={() => removeRule(rule)}
								>
									Remove rule
								</button>
							</div>
						</div>
					{/if}
				</section>
			{:else}
				<div class="card p-6 text-center">
					<p class="text-sm font-semibold">No automation rules yet</p>
					<p class="mt-1 text-xs muted">
						Start from a YAML blueprint or let an MCP agent propose one for your approval.
					</p>
					<button class="mt-3 btn-primary" onclick={() => (showBlueprints = true)}>
						+ Add rule
					</button>
				</div>
			{/each}
		</div>
	{/if}
</section>

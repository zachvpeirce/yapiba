<!-- One task in full, in a side panel. A native dialog gives focus trapping and Escape. -->
<script lang="ts">
	import { onMount } from 'svelte';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import ProposalCard from '#lib/ProposalCard.svelte';
	import RichText from '#lib/RichText.svelte';
	import UndoBar from '#lib/UndoBar.svelte';
	import { AGENTS, ME, assigneeName } from '#lib/agents.ts';
	import { displayName } from '#lib/contact.ts';
	import { taskHref } from '#lib/links.ts';
	import { askChat, fresh } from '#lib/messages.svelte.ts';
	import { plainText } from '#lib/plain.ts';
	import {
		ago,
		columnOf,
		dayKey,
		dueText,
		isClosed,
		snoozeTime,
		wakeText,
		type Snooze
	} from '#lib/rules.ts';
	import {
		conversation as known,
		data,
		person,
		seen,
		setStatus,
		setTaskArchived,
		snooze,
		unsnooze
	} from '#lib/store.svelte.ts';
	import { TYPE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import type { Message, Priority, Status } from '#lib/types.ts';
	import { claimInlineUndo, offerUndo } from '#lib/undo.svelte.ts';

	let {
		taskId,
		onclose,
		oncompleted
	}: { taskId: string; onclose: () => void; oncompleted?: () => void } = $props();

	const task = $derived(data.tasks.find((t) => t.id === taskId));
	const who = $derived(task?.personId ? person(task.personId) : undefined);
	const conversation = $derived(task?.conversationId ? known(task.conversationId) : undefined);

	const activePeople = $derived(
		data.people
			.filter((p) => !p.archivedAt)
			.sort((a, b) => displayName(a).localeCompare(displayName(b)))
	);

	let stored = $state.raw<Message[]>([]);
	$effect(() => {
		const id = task?.conversationId;
		void fresh.tick;
		if (!id) return;
		askChat({ conversation: id, limit: 10 })
			.then((page) => {
				seen(page.conversations);
				stored = page.messages;
			})
			// The panel still works without the last few lines.
			.catch(() => {});
	});
	const recent = $derived(
		[...stored, ...data.sent.filter((m) => m.conversationId === task?.conversationId)]
			.filter((m) => !m.reaction)
			.slice(-3)
	);
	const draft = $derived(data.drafts.find((d) => d.conversationId === task?.conversationId));

	const priorities: Priority[] = ['High', 'Medium', 'Low'];
	const assignees = [ME, ...AGENTS.map((a) => a.id)];
	const choices: [Snooze, string][] = [
		['later', 'Later today'],
		['tomorrow', 'Tomorrow'],
		['next-week', 'Next week']
	];

	let editingReason = $state(false);
	let reasonDraft = $state('');
	let titleError = $state(false);
	let savedFlash = $state(false);
	let savedTimer: ReturnType<typeof setTimeout> | undefined;
	let dialog = $state<HTMLDialogElement>();
	$effect(() => {
		dialog?.showModal();
	});
	onMount(() => claimInlineUndo());

	function flashSaved() {
		savedFlash = true;
		clearTimeout(savedTimer);
		savedTimer = setTimeout(() => (savedFlash = false), 1800);
	}

	let lastSeenSavedAt = sync.savedAt;
	$effect(() => {
		if (sync.savedAt > lastSeenSavedAt) {
			lastSeenSavedAt = sync.savedAt;
			flashSaved();
		}
	});

	const now = $derived(new Date());
	const duePresets = $derived([
		['Today', dayKey(now)],
		['Tomorrow', dayKey(now, 1)],
		['Next week', dayKey(now, 7)]
	] as const);

	function startEditReason() {
		reasonDraft = task?.reason ?? '';
		editingReason = true;
	}

	function saveReason() {
		if (task) {
			task.reason = reasonDraft.trim();
			flashSaved();
		}
		editingReason = false;
	}

	function changeStatus(value: string) {
		if (!task) return;
		const id = task.id;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		if (value === 'later') {
			snooze(taskId, 'tomorrow');
			offerUndo('Tucked away until tomorrow', () => {
				const found = data.tasks.find((t) => t.id === id);
				if (found) Object.assign(found, before);
			});
		} else {
			setStatus(taskId, value as Status);
			if (value === 'done') oncompleted?.();
			if (value === 'done' || value === 'wont-do') {
				offerUndo(
					value === 'done' ? 'Marked done' : 'Marked won’t do',
					() => {
						const found = data.tasks.find((t) => t.id === id);
						if (found) Object.assign(found, before);
					},
					{ tone: value === 'done' ? 'done' : 'default' }
				);
			}
		}
		flashSaved();
	}

	function snoozeWithUndo(choice: Snooze) {
		if (!task) return;
		const id = task.id;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		const wake = snoozeTime(choice, new Date());
		snooze(id, choice);
		flashSaved();
		offerUndo(`Tucked away until ${wakeText(wake)}`, () => {
			const found = data.tasks.find((t) => t.id === id);
			if (found) Object.assign(found, before);
		});
	}

	/** Closing from the footer shuts the panel, so offer the way back. */
	function finish(status: 'done' | 'wont-do') {
		if (!task) return;
		const id = task.id;
		const title = task.title;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		setStatus(id, status);
		if (status === 'done') oncompleted?.();
		offerUndo(
			status === 'done' ? `Done: ${title}` : `Set aside: ${title}`,
			() => {
				const found = data.tasks.find((t) => t.id === id);
				if (found) Object.assign(found, before);
			},
			{ tone: status === 'done' ? 'done' : 'default' }
		);
		dialog?.close();
	}

	function archive() {
		const id = taskId;
		setTaskArchived(id, true);
		offerUndo('Task archived', () => setTaskArchived(id, false));
		dialog?.close();
	}
</script>

<!-- Clicking the dimmed area closes it; Escape does the same from the keyboard. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={dialog}
	{onclose}
	oncancel={(e) => {
		if (editingReason) {
			e.preventDefault();
			editingReason = false;
		}
	}}
	onclick={(e) => e.target === dialog && dialog?.close()}
	aria-label={task?.title}
	class="anim-drawer fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-md border-l border-hairline surface-panel text-slate-900 shadow-2xl backdrop:bg-slate-950/45 backdrop:backdrop-blur-[1px] dark:text-slate-100"
>
	{#if task}
		<div class="flex h-full flex-col">
			<header class="flex items-center gap-2 border-b border-hairline px-4 py-3">
				<span class="chip {TYPE[task.type].chip}">
					<span aria-hidden="true" class="size-1.5 rounded-full {TYPE[task.type].dot}"></span>
					{TYPE[task.type].label}
				</span>
				{#if task.source === 'rule'}
					<span class="pill-clause text-[10px]">Rule</span>
				{/if}
				<span class="text-[11px] muted tabular-nums">Added {ago(task.since, now)}</span>
				{#if sync.saving}
					<span class="text-[11px] font-medium muted" role="status">Saving…</span>
				{:else if savedFlash}
					<span
						role="status"
						class="anim-popover inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300"
					>
						<span aria-hidden="true" class="size-1.5 rounded-full bg-emerald-500"></span>
						Saved
					</span>
				{/if}
				<button
					type="button"
					class="ml-auto btn-quiet !min-h-7 !px-2"
					aria-label="Close panel"
					onclick={() => dialog?.close()}
				>
					<span class="text-xs">Close</span>
					<svg
						aria-hidden="true"
						viewBox="0 0 16 16"
						class="size-3.5 fill-none stroke-current stroke-2"
						stroke-linecap="round"
					>
						<path d="M4 4l8 8M12 4l-8 8" />
					</svg>
				</button>
			</header>

			<div class="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
				{#if task.archivedAt}
					<p class="card-subtle px-3 py-2 text-xs" role="status">
						Archived.
						{#if who?.archivedAt}
							It stays hidden while {displayName(who)} is archived too.
						{/if}
					</p>
				{/if}

				<!-- Title & Description -->
				<div class="space-y-3">
					<label class="block space-y-1">
						<span class="eyebrow">Title</span>
						<input
							class="w-full field !py-1.5 text-sm font-bold tracking-tight"
							aria-label="Title"
							aria-invalid={!!titleError}
							maxlength="500"
							value={task.title}
							oninput={() => (titleError = false)}
							onchange={(e) => {
								const title = e.currentTarget.value.trim();
								if (title) {
									task.title = title;
									titleError = false;
									flashSaved();
								} else {
									e.currentTarget.value = task.title;
									titleError = true;
								}
							}}
						/>
						{#if titleError}
							<p class="text-[11px] font-medium text-amber-700 dark:text-amber-300" role="status">
								Title cannot be empty — kept the previous one.
							</p>
						{/if}
					</label>

					<div class="space-y-1">
						<div class="flex items-center justify-between gap-2">
							<span class="eyebrow">Description</span>
							{#if !editingReason}
								<button
									type="button"
									class="btn-quiet min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
									onclick={startEditReason}
								>
									{task.reason ? 'Edit' : '+ Add'}
								</button>
							{/if}
						</div>

						{#if editingReason}
							<div class="space-y-1.5">
								<!-- svelte-ignore a11y_autofocus -->
								<textarea
									bind:value={reasonDraft}
									rows="3"
									maxlength="2000"
									class="field-sizing-content max-h-44 w-full resize-none field text-xs leading-relaxed"
									aria-label="Description"
									placeholder="Add details, context, or links…"
									onkeydown={(e) => {
										if (e.key === 'Escape') {
											e.preventDefault();
											e.stopPropagation();
											editingReason = false;
										} else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
											e.preventDefault();
											saveReason();
										}
									}}
									autofocus></textarea>
								<div class="flex justify-end gap-1.5">
									<button
										type="button"
										class="btn-quiet min-h-7 pointer-coarse:min-h-10"
										onclick={() => (editingReason = false)}
									>
										Cancel
									</button>
									<button
										type="button"
										class="btn-primary min-h-7 pointer-coarse:min-h-10"
										onclick={saveReason}
									>
										Save description
									</button>
								</div>
							</div>
						{:else if task.reason}
							<div
								class="rounded-lg border border-hairline bg-slate-50/70 px-3 py-2 text-xs leading-relaxed text-slate-700 dark:bg-slate-800/40 dark:text-slate-200"
							>
								<RichText text={task.reason} compactUrls />
							</div>
						{:else}
							<button
								type="button"
								class="w-full cursor-pointer rounded-lg border border-dashed border-slate-300/80 px-3 py-2 text-left text-xs muted transition-colors hover:border-blue-500/60 hover:text-slate-900 dark:border-slate-700 dark:hover:text-slate-100"
								onclick={startEditReason}
							>
								Add a description, notes, or links…
							</button>
						{/if}
					</div>
				</div>

				{#if task.type === 'proposal' && task.proposal}
					<ProposalCard {task} {who} ondone={() => dialog?.close()} />
				{/if}

				<!-- Structured properties card -->
				<div class="card-subtle p-3">
					<dl class="grid grid-cols-[5.25rem_1fr] items-center gap-x-3 gap-y-2.5">
						<dt class="eyebrow">Status</dt>
						<dd>
							<select
								class="w-full field !py-1"
								aria-label="Status"
								value={columnOf(task, now)}
								onchange={(e) => changeStatus(e.currentTarget.value)}
							>
								<option value="todo">To do</option>
								<option value="doing">Doing</option>
								<option value="later">Later</option>
								<option value="done">Done</option>
								<option value="wont-do">Won’t do</option>
							</select>
						</dd>

						<dt class="eyebrow">Priority</dt>
						<dd>
							<div class="grid grid-cols-3 gap-1" role="group" aria-label="Priority">
								{#each priorities as p (p)}
									<button
										type="button"
										class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
										aria-pressed={task.priority === p}
										onclick={() => {
											task.priority = p;
											flashSaved();
										}}
									>
										{p}
									</button>
								{/each}
							</div>
						</dd>

						<dt class="eyebrow">Due</dt>
						<dd class="space-y-1.5">
							<div class="flex items-center gap-1.5">
								<input
									type="date"
									class="min-w-0 flex-1 field !py-1"
									aria-label="Due date"
									value={task.dueOn ?? ''}
									onchange={(e) => {
										task.dueOn = e.currentTarget.value || undefined;
										flashSaved();
									}}
								/>
								{#if task.dueOn}
									<button
										type="button"
										class="btn-quiet min-h-7 shrink-0 px-2 pointer-coarse:min-h-10"
										onclick={() => {
											task.dueOn = undefined;
											flashSaved();
										}}
									>
										Clear
									</button>
								{/if}
							</div>
							<div class="flex flex-wrap gap-1" role="group" aria-label="Due date shortcuts">
								{#each duePresets as [label, key] (label)}
									<button
										type="button"
										aria-pressed={task.dueOn === key}
										class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-9"
										onclick={() => {
											task.dueOn = key;
											flashSaved();
										}}
									>
										{label}
									</button>
								{/each}
								{#if task.dueOn}
									<span class="ml-auto self-center text-[11px] font-medium muted">
										{dueText(task.dueOn, now)}
									</span>
								{/if}
							</div>
						</dd>

						<dt class="eyebrow">Person</dt>
						<dd>
							<select
								class="w-full field !py-1"
								aria-label="About whom"
								value={task.personId ?? ''}
								onchange={(e) => {
									task.personId = e.currentTarget.value || undefined;
									if (!task.personId) task.conversationId = undefined;
									flashSaved();
								}}
							>
								<option value="">No person</option>
								{#each activePeople as p (p.id)}
									<option value={p.id}>{displayName(p)}</option>
								{/each}
							</select>
						</dd>

						<dt class="eyebrow">Assigned</dt>
						<dd>
							<select
								class="w-full field !py-1"
								aria-label="Assigned to"
								disabled={isClosed(task)}
								bind:value={task.assignee}
								onchange={flashSaved}
							>
								{#each assignees as a (a)}<option value={a}>{assigneeName(a)}</option>{/each}
							</select>
							{#if task.assignee !== ME && !isClosed(task)}
								<p class="mt-1 text-[11px] muted">Assigned to an agent.</p>
							{/if}
						</dd>
					</dl>
				</div>

				<!-- One-step snooze -->
				{#if !isClosed(task)}
					<div class="space-y-1.5">
						<div class="flex items-baseline justify-between gap-2">
							<h3 class="eyebrow">Snooze until</h3>
							<span class="text-[11px] muted">Moves to Later</span>
						</div>
						<div class="grid grid-cols-3 gap-1.5">
							{#each choices as [choice, label] (choice)}
								<button type="button" class="btn !px-2" onclick={() => snoozeWithUndo(choice)}>
									{label}
								</button>
							{/each}
						</div>
						{#if columnOf(task, now) === 'later' && task.snoozedUntil}
							<div
								class="anim-popover flex items-center justify-between gap-2 card-subtle px-2.5 py-1.5 text-xs"
							>
								<span class="flex items-center gap-1.5 muted">
									<span aria-hidden="true" class="size-1.5 rounded-full bg-amber-400"></span>
									Back {wakeText(task.snoozedUntil)}
								</span>
								<button
									type="button"
									class="btn-primary min-h-7 pointer-coarse:min-h-10"
									onclick={() => {
										unsnooze(task.id);
										flashSaved();
									}}
								>
									Un-snooze
								</button>
							</div>
						{/if}
					</div>
				{/if}

				<!-- Suggested opening line (nudge opener) -->
				{#if task.opener && !isClosed(task)}
					<div
						class="rounded-xl border border-blue-500/25 bg-blue-500/5 p-3 dark:border-blue-400/25 dark:bg-blue-500/10"
					>
						<div class="flex items-center justify-between gap-2">
							<span class="eyebrow !text-blue-700 dark:!text-blue-300">Suggested opener</span>
							<CopyButton value={task.opener} label="Copy" compact />
						</div>
						<p class="mt-1 text-xs leading-relaxed">
							<RichText text={task.opener} compactUrls />
						</p>
					</div>
				{/if}

				<!-- Person & conversation context -->
				{#if who}
					<div class="card p-3">
						<div class="flex items-center gap-2.5">
							<Avatar name={displayName(who)} size="sm" />
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-bold">{displayName(who)}</p>
								{#if who.about}
									<p class="truncate text-[11px] muted">{who.about}</p>
								{/if}
							</div>
							{#if conversation}
								<ChannelIcon channel={conversation.channel} text={conversation.channel} />
							{/if}
						</div>

						{#if recent.length}
							<ul class="mt-2.5 space-y-1.5 border-t border-hairline pt-2.5">
								{#each recent as m (m.id)}
									<li class="flex justify-between gap-2 text-xs leading-snug">
										<span class="min-w-0 break-words">
											<strong class="font-semibold">
												{m.senderId === 'me' ? 'You' : (person(m.senderId)?.name.given ?? 'Them')}:
											</strong>
											{#if m.deleted}
												<span class="muted italic">Message deleted</span>
											{:else}
												<RichText text={plainText(m.text)} compactUrls />
											{/if}
										</span>
										<span class="shrink-0 text-[11px] muted tabular-nums">{ago(m.at, now)}</span>
									</li>
								{/each}
							</ul>
						{/if}

						{#if draft && !isClosed(task)}
							<div
								class="mt-2.5 rounded-lg border border-teal-500/30 bg-teal-500/8 p-2.5 text-xs dark:bg-teal-500/12"
							>
								<div class="flex items-center justify-between gap-2">
									<span class="eyebrow !text-teal-700 dark:!text-teal-300">
										Suggested reply · not sent
									</span>
									<CopyButton value={draft.text} label="Copy draft" compact />
								</div>
								<p class="mt-1 leading-relaxed">
									<RichText text={draft.text} compactUrls />
								</p>
								{#if draft.why}
									<p class="mt-1 text-[11px] muted">{draft.why}</p>
								{/if}
							</div>
						{/if}

						<a class="mt-3 btn-primary w-full" href={taskHref(task)}>
							{task.type !== 'identity' && conversation
								? `Open ${conversation.channel} chat`
								: 'Open profile'} →
						</a>
					</div>
				{/if}
			</div>

			<UndoBar variant="inline" />

			<footer class="flex items-center gap-2 border-t border-hairline px-4 py-3">
				{#if task.archivedAt}
					<button class="btn-primary" onclick={() => setTaskArchived(task.id, false)}>
						Restore
					</button>
				{:else}
					{#if isClosed(task)}
						<button class="btn" onclick={() => setStatus(task.id, 'todo')}>Reopen</button>
					{:else}
						<button class="btn-primary" onclick={() => finish('done')}>
							<svg
								aria-hidden="true"
								viewBox="0 0 16 16"
								class="size-3.5 fill-none stroke-current stroke-[2.2]"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
							</svg>
							Done
						</button>
						<button class="btn-quiet" onclick={() => finish('wont-do')}>Won’t do</button>
					{/if}
					<button class="ml-auto btn-quiet" onclick={archive}>Archive</button>
				{/if}
			</footer>
		</div>
	{/if}
</dialog>

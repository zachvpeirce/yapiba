<!-- One task in full, in a side panel. A native dialog gives focus trapping and Escape. -->
<script lang="ts">
	import ContactPicker from '#lib/ContactPicker.svelte';
	import { onMount } from 'svelte';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import ProposalCard from '#lib/ProposalCard.svelte';
	import RichText from '#lib/RichText.svelte';
	import RuleOrigin from '#lib/RuleOrigin.svelte';
	import SourceLines from '#lib/SourceLines.svelte';
	import UndoBar from '#lib/UndoBar.svelte';
	import { AGENTS, ME, assigneeName } from '#lib/agents.ts';
	import { displayName } from '#lib/contact.ts';
	import { openCalendar, openNow } from '#lib/datePicker.ts';
	import { taskHref } from '#lib/links.ts';
	import { askChat, fresh } from '#lib/messages.svelte.ts';
	import { plainText } from '#lib/plain.ts';
	import {
		ago,
		dayKey,
		dueState,
		dueText,
		isClosed,
		isSnoozed,
		morningOf,
		wakeText,
		type Snooze
	} from '#lib/rules.ts';
	import { conversation as known, data, person, seen, setTaskArchived } from '#lib/store.svelte.ts';
	import { DUE, TYPE, TYPE_CHIP } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import { finishTask, reopenTask, snoozeTask, wakeTask } from '#lib/taskActions.ts';
	import type { Message, Priority } from '#lib/types.ts';
	import { claimInlineUndo, offerUndo } from '#lib/undo.svelte.ts';

	let {
		taskId,
		onclose,
		oncompleted
	}: { taskId: string; onclose: () => void; oncompleted?: () => void } = $props();

	const task = $derived(data.tasks.find((t) => t.id === taskId));
	const who = $derived(task?.personId ? person(task.personId) : undefined);
	const conversation = $derived(task?.conversationId ? known(task.conversationId) : undefined);
	/** The task's contact, or else the one its chat has since been linked to. */
	const contact = $derived(
		who ??
			(conversation?.kind === 'direct' && conversation.participantIds[0]
				? person(conversation.participantIds[0])
				: undefined)
	);
	let chatGone = $state(false);
	/** A chat may have been unlinked from the task's contact since; it is still where this is from. */
	const href = $derived.by(() => {
		if (!task) return undefined;
		if (chatGone) return taskHref({ ...task, conversationId: undefined });
		const moved =
			who && conversation?.kind === 'direct' && !conversation.participantIds.includes(who.id);
		return taskHref(moved ? { ...task, personId: undefined } : task);
	});
	const opensChat = $derived(
		!!task?.conversationId && !chatGone && !(task.type === 'identity' && task.personId)
	);

	let stored = $state.raw<Message[]>([]);
	$effect(() => {
		const id = task?.conversationId;
		void fresh.tick;
		if (!id) return;
		askChat({ conversation: id, limit: 10 })
			.then((page) => {
				seen(page.conversations);
				chatGone = !page.conversations.length;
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
	/** Made by a rule or an agent: show the chat as it was then, not as it is now. */
	const madeAt = $derived(
		task && (task.origin || task.source === 'rule' || task.source === 'agent' || task.proposal)
			? (task.origin?.at ?? task.since)
			: undefined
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

	let pickingDate = $state(false);
	let pickingDue = $state(false);

	function snoozeFor(when: Snooze | Date, untilReply = false) {
		if (!task) return;
		snoozeTask(task.id, when, untilReply);
		pickingDate = false;
		flashSaved();
	}

	/** Closing from the footer shuts the panel. */
	function finish(status: 'done' | 'wont-do') {
		if (!task) return;
		finishTask(task.id, status);
		if (status === 'done') oncompleted?.();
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
				<span class="chip {TYPE_CHIP}">
					<span
						aria-hidden="true"
						class="size-1.5 rounded-full {DUE[dueState(task.dueOn, now)].dot}"
					></span>
					{TYPE[task.type]}
				</span>
				{#if task.source === 'rule'}
					<span class="pill-clause text-[10px]">Rule</span>
				{/if}
				{#if isClosed(task)}
					<span class="chip bg-slate-500/10 muted">
						{task.status === 'done' ? 'Done' : 'Won’t do'}
					</span>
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

				{#if task.origin || task.source === 'rule'}
					<RuleOrigin origin={task.origin} ruleId={task.ruleId} />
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
							{#if task.dueOn || pickingDue}
								<div class="flex items-center gap-1.5">
									<input
										type="date"
										class="min-w-0 flex-1 field !py-1"
										aria-label="Due date"
										value={task.dueOn ?? ''}
										onclick={openCalendar}
										{@attach pickingDue ? openNow : undefined}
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
												pickingDue = false;
												flashSaved();
											}}
										>
											Clear
										</button>
									{/if}
								</div>
							{/if}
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
								{#if !task.dueOn}
									<button
										type="button"
										class="toggle min-h-7 px-2 text-[11px] pointer-coarse:min-h-9"
										aria-pressed={pickingDue}
										aria-expanded={pickingDue}
										onclick={() => (pickingDue = !pickingDue)}
									>
										Pick date
									</button>
								{:else}
									<span class="ml-auto self-center text-[11px] font-medium muted">
										{dueText(task.dueOn, now)}
									</span>
								{/if}
							</div>
						</dd>

						<dt class="eyebrow">Contact</dt>
						<dd>
							<ContactPicker
								value={task.personId ?? ''}
								onpick={(id) => {
									task.personId = id || undefined;
									if (!id) task.conversationId = undefined;
									flashSaved();
								}}
							/>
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
				{#if who || task.conversationId}
					{@const name = contact ? displayName(contact) : (conversation?.title ?? 'Chat')}
					<div class="card p-3">
						<div class="flex items-center gap-2.5">
							<Avatar {name} size="sm" />
							<div class="min-w-0 flex-1">
								<p class="truncate text-sm font-bold">{name}</p>
								{#if contact?.about}
									<p class="truncate text-[11px] muted">{contact.about}</p>
								{:else if !contact && conversation}
									<p class="truncate text-[11px] muted">
										{conversation.kind === 'group' ? 'Group chat' : 'Not linked to a contact'}
									</p>
								{/if}
							</div>
							{#if conversation}
								<ChannelIcon channel={conversation.channel} text={conversation.channel} />
							{/if}
						</div>

						{#if madeAt && task.conversationId}
							<div class="mt-2.5 border-t border-hairline pt-2.5">
								<p class="mb-1.5 eyebrow">As it was then</p>
								<SourceLines
									conversationId={task.conversationId}
									messageIds={task.origin?.messageIds}
									until={madeAt}
								/>
							</div>
						{:else if recent.length}
							<ul class="mt-2.5 space-y-1.5 border-t border-hairline pt-2.5">
								{#each recent as m (m.id)}
									<li class="flex justify-between gap-2 text-xs leading-snug">
										<span class="min-w-0 break-words">
											<strong class="font-semibold">
												{m.senderId === 'me'
													? 'You'
													: (person(m.senderId)?.name.given ?? m.senderName ?? 'Them')}:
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

						{#if chatGone}
							<p class="mt-2.5 text-[11px] muted" role="status">That chat is no longer here.</p>
						{/if}

						{#if href}
							<a class="mt-3 btn-primary w-full" {href} onclick={() => dialog?.close()}>
								{opensChat
									? `Open ${conversation ? `${conversation.channel} ` : ''}chat`
									: 'Open profile'} →
							</a>
						{/if}
					</div>
				{/if}
			</div>

			<UndoBar variant="inline" />

			{#if !task.archivedAt && !isClosed(task)}
				<div class="space-y-1.5 border-t border-hairline px-4 pt-2.5">
					{#if isSnoozed(task, now) && task.snoozedUntil}
						<p class="flex items-center justify-between gap-2 text-xs muted" role="status">
							<span>
								{task.wakeOnReply ? 'Snoozed until they reply, or' : 'Snoozed until'}
								{wakeText(task.snoozedUntil)}
							</span>
							<button
								type="button"
								class="btn-quiet min-h-7 px-2 pointer-coarse:min-h-10"
								onclick={() => wakeTask(taskId)}
							>
								Wake now
							</button>
						</p>
					{/if}
					<div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Snooze until">
						<span class="mr-0.5 eyebrow">Snooze</span>
						{#each choices as [choice, label] (choice)}
							<button type="button" class="btn !px-2" onclick={() => snoozeFor(choice)}>
								{label}
							</button>
						{/each}
						<button
							type="button"
							class="toggle !px-2"
							aria-pressed={pickingDate}
							aria-expanded={pickingDate}
							onclick={() => (pickingDate = !pickingDate)}
						>
							Pick date
						</button>
						{#if task.personId || task.conversationId}
							<button
								type="button"
								class="btn !px-2"
								title="Comes back when they write, or next week"
								onclick={() => snoozeFor('next-week', true)}
							>
								Until they reply
							</button>
						{/if}
					</div>
					{#if pickingDate}
						<input
							type="date"
							class="w-full field !py-1"
							aria-label="Snooze until date"
							min={dayKey(now, 1)}
							onclick={openCalendar}
							{@attach openNow}
							onchange={(e) => {
								const day = e.currentTarget.value;
								// Typing a year passes through dates long gone.
								const until = day > dayKey(now) ? morningOf(day) : undefined;
								if (until) snoozeFor(until);
							}}
						/>
					{/if}
				</div>
			{/if}

			<footer
				class={[
					'flex items-center gap-2 px-4 py-3',
					(task.archivedAt || isClosed(task)) && 'border-t border-hairline'
				]}
			>
				{#if task.archivedAt}
					<button class="btn-primary" onclick={() => setTaskArchived(task.id, false)}>
						Restore
					</button>
				{:else}
					{#if isClosed(task)}
						<button class="btn" onclick={() => reopenTask(task.id)}>Reopen</button>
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

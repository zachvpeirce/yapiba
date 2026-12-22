<!--
	Collapsible right-hand Context Peek rail on xl+ desktop chats.
	Shows contact summary, active tasks, pending agent proposals, and private notes right beside
	the conversation so you never have to switch tabs just to look up a detail.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import AddTask from '#lib/AddTask.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import ProposalCard from '#lib/ProposalCard.svelte';
	import RichText from '#lib/RichText.svelte';
	import { safeHttpUrl } from '#lib/linkify.ts';
	import { birthdayText } from '#lib/people.ts';
	import { dayKey, dayText, dueText, wakeText } from '#lib/rules.ts';
	import { addNote, data, setStatus, tierColor } from '#lib/store.svelte.ts';
	import { TIER, TIER_DOT, TYPE } from '#lib/style.ts';
	import { activeContactTasks, snoozedContactTasks } from '#lib/taskSignals.ts';
	import type { Person, Task } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		who,
		conversationId,
		now,
		onclose,
		onopentask
	}: {
		who: Person;
		conversationId?: string;
		now: Date;
		onclose: () => void;
		onopentask: (taskId: string) => void;
	} = $props();

	let addingTask = $state(false);
	let note = $state('');
	let noteSaved = $state(false);
	let noteSavedTimer: ReturnType<typeof setTimeout> | undefined;
	let completingIds = $state<string[]>([]);

	const fromPeople = $derived(page.url.pathname.startsWith(resolve('/people')));
	const profileHref = $derived(
		(fromPeople
			? resolve('/people/[id]', { id: who.id })
			: resolve('/thread/[id]/profile', { id: who.id })) + page.url.search
	);

	const activeTasks = $derived(activeContactTasks(data.tasks, data.people, who.id, now));
	const snoozedTasks = $derived(snoozedContactTasks(data.tasks, data.people, who.id, now));
	const proposalTasks = $derived(activeTasks.filter((t) => t.type === 'proposal' && t.proposal));
	const regularTasks = $derived(activeTasks.filter((t) => !(t.type === 'proposal' && t.proposal)));
	const todayKey = $derived(dayKey(now));

	const primaryPhone = $derived(who.phones.find((p) => p.primary) ?? who.phones[0]);
	const primaryEmail = $derived(who.emails.find((e) => e.primary) ?? who.emails[0]);
	const primaryUrl = $derived(who.urls[0]);
	const org = $derived(who.organizations[0]);

	function quickComplete(task: Task, event: MouseEvent) {
		event.stopPropagation();
		const id = task.id;
		if (completingIds.includes(id)) return;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		const title = task.title;
		const reduced =
			typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
		const finishNow = () => {
			completingIds = completingIds.filter((x) => x !== id);
			setStatus(id, 'done');
			offerUndo(
				`Done: ${title}`,
				() => {
					const found = data.tasks.find((t) => t.id === id);
					if (found) Object.assign(found, before);
				},
				{ tone: 'done' }
			);
		};
		if (reduced) {
			finishNow();
		} else {
			completingIds = [...completingIds, id];
			setTimeout(finishNow, 220);
		}
	}

	function saveNote() {
		if (!note.trim()) return;
		addNote(who.id, note.trim());
		note = '';
		noteSaved = true;
		clearTimeout(noteSavedTimer);
		noteSavedTimer = setTimeout(() => (noteSaved = false), 1800);
	}

	function submitNote(event: SubmitEvent) {
		event.preventDefault();
		saveNote();
	}
</script>

<aside
	aria-label="Contact context"
	class="hidden h-full w-[19rem] shrink-0 flex-col border-l border-hairline surface-panel xl:flex"
>
	<header class="flex shrink-0 items-center justify-between border-b border-hairline px-3.5 py-2.5">
		<span class="eyebrow">Context</span>
		<button
			type="button"
			class="btn-quiet min-h-7 px-2 pointer-coarse:min-h-10"
			aria-label="Hide context panel"
			title="Hide context"
			onclick={onclose}
		>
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

	<div class="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3.5">
		<!-- Contact summary -->
		<section class="space-y-2 text-xs">
			<div class="flex flex-wrap items-center gap-1.5">
				<span class="inline-flex items-center gap-1 font-semibold {TIER[tierColor(who.tier)]}">
					<span aria-hidden="true" class="size-1.5 rounded-full {TIER_DOT[tierColor(who.tier)]}"
					></span>
					{who.tier}
				</span>
				{#if org?.title || org?.name}
					<span aria-hidden="true" class="opacity-40">·</span>
					<span class="truncate muted">{[org.title, org.name].filter(Boolean).join(' · ')}</span>
				{/if}
			</div>

			{#if who.about}
				<p class="leading-relaxed">
					<RichText text={who.about} compactUrls />
				</p>
			{/if}

			{#if who.birthday}
				<p class="flex items-center gap-1.5 text-xs muted">
					<svg
						aria-hidden="true"
						viewBox="0 0 24 24"
						class="size-3.5 shrink-0 fill-none stroke-current stroke-2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<rect x="3" y="11" width="18" height="10" rx="2" />
						<path d="M12 11V7m0-4v1M7 11V9m10 2V9M3 15h18" />
					</svg>
					<span>{birthdayText(who.birthday, now)}</span>
				</p>
			{/if}

			{#if primaryPhone || primaryEmail || primaryUrl}
				<div class="space-y-1.5 card-subtle p-2.5">
					{#if primaryPhone}
						<div class="flex items-center gap-1.5">
							<a
								href="tel:{primaryPhone.e164 ?? primaryPhone.value}"
								class="min-w-0 flex-1 truncate font-medium text-blue-600 hover:underline dark:text-blue-400"
							>
								{primaryPhone.value}
							</a>
							<CopyButton value={primaryPhone.value} label="Copy phone" compact />
						</div>
					{/if}
					{#if primaryEmail}
						<div class="flex items-center gap-1.5">
							<a
								href="mailto:{primaryEmail.value}"
								class="min-w-0 flex-1 truncate font-medium text-blue-600 hover:underline dark:text-blue-400"
							>
								{primaryEmail.value}
							</a>
							<CopyButton value={primaryEmail.value} label="Copy email" compact />
						</div>
					{/if}
					{#if primaryUrl}
						{@const href = safeHttpUrl(primaryUrl.value, true)}
						<div class="flex items-center gap-1.5">
							{#if href}
								<a
									{href}
									target="_blank"
									rel="noopener noreferrer nofollow"
									class="min-w-0 flex-1 truncate font-medium text-blue-600 hover:underline dark:text-blue-400"
								>
									{primaryUrl.value}
								</a>
							{:else}
								<span class="min-w-0 flex-1 truncate">{primaryUrl.value}</span>
							{/if}
							<CopyButton value={primaryUrl.value} label="Copy link" compact />
						</div>
					{/if}
				</div>
			{/if}

			{#if who.labels.length}
				<div class="flex flex-wrap gap-1">
					{#each who.labels as label (label)}
						<span class="pill-clause text-[11px]">{label}</span>
					{/each}
				</div>
			{/if}
		</section>

		<!-- Stored Agent Proposals (if any for this contact) -->
		{#if proposalTasks.length}
			<div class="space-y-2 border-t border-hairline pt-3">
				{#each proposalTasks as task (task.id)}
					<ProposalCard {task} {who} showTitle compact />
				{/each}
			</div>
		{/if}

		<!-- Tasks for this contact -->
		{#if !who.archivedAt}
			<section class="border-t border-hairline pt-3">
				<div class="flex items-center justify-between gap-2">
					<h2 class="eyebrow tabular-nums">
						Tasks{regularTasks.length + snoozedTasks.length
							? ` (${regularTasks.length + snoozedTasks.length})`
							: ''}
					</h2>
					<button
						type="button"
						class="btn-quiet min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
						onclick={() => (addingTask = !addingTask)}
					>
						{addingTask ? 'Cancel' : '+ Task'}
					</button>
				</div>

				{#if addingTask}
					<div class="mt-2">
						<AddTask personId={who.id} {conversationId} bind:open={addingTask} hideTrigger />
					</div>
				{/if}

				{#if regularTasks.length || snoozedTasks.length}
					<ul class="mt-2 space-y-1.5">
						{#each regularTasks as task (task.id)}
							{@const completing = completingIds.includes(task.id)}
							<li
								class={[
									'flex items-start gap-1.5 rounded-lg border border-hairline bg-slate-50/70 p-2 text-xs transition-[border-color,opacity,background-color] duration-200 hover:border-blue-500/50 dark:bg-slate-800/40',
									completing && 'border-emerald-500/50 bg-emerald-500/10 opacity-75'
								]}
							>
								<button
									type="button"
									class="min-w-0 flex-1 cursor-pointer text-left"
									aria-haspopup="dialog"
									onclick={() => onopentask(task.id)}
								>
									<span class="flex items-center gap-1.5">
										<span
											aria-hidden="true"
											class="size-1.5 shrink-0 rounded-full {TYPE[task.type].dot}"
										></span>
										<span class={['truncate font-semibold', completing && 'line-through']}>
											{task.title}
										</span>
									</span>
									{#if task.reason}
										<span class="mt-0.5 line-clamp-2 block text-[11px] leading-snug muted">
											{task.reason}
										</span>
									{/if}
									{#if task.dueOn}
										<span
											class={[
												'mt-1 chip inline-block tabular-nums',
												task.dueOn <= todayKey
													? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
													: 'bg-slate-500/10 muted'
											]}
										>
											{dueText(task.dueOn, now)}
										</span>
									{/if}
								</button>
								<button
									type="button"
									class={[
										'relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors before:absolute before:-inset-1.5 before:content-[""]',
										completing
											? 'border-emerald-500 bg-emerald-500 text-white'
											: 'border-transparent text-slate-400 hover:border-emerald-500/30 hover:bg-emerald-500/12 hover:text-emerald-600 dark:hover:text-emerald-400'
									]}
									title="Mark done"
									aria-label="Mark “{task.title}” done"
									onclick={(e) => quickComplete(task, e)}
								>
									<svg
										aria-hidden="true"
										viewBox="0 0 16 16"
										class="size-3.5 fill-none stroke-current stroke-[2.2]"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
									</svg>
								</button>
							</li>
						{/each}
						{#each snoozedTasks as task (task.id)}
							<li>
								<button
									type="button"
									class="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-hairline px-2 py-1.5 text-left text-xs opacity-70 hover:opacity-100"
									aria-haspopup="dialog"
									onclick={() => onopentask(task.id)}
								>
									<span class="truncate font-medium">{task.title}</span>
									{#if task.snoozedUntil}
										<span class="shrink-0 text-[10px] muted">{wakeText(task.snoozedUntil)}</span>
									{/if}
								</button>
							</li>
						{/each}
					</ul>
				{:else if !addingTask}
					<p class="mt-1.5 text-xs muted">No open tasks.</p>
				{/if}
			</section>
		{/if}

		<!-- Private Notes right beside the chat -->
		<section class="border-t border-hairline pt-3">
			<div class="flex items-center justify-between gap-2">
				<h2 class="eyebrow tabular-nums">
					Notes{who.notes.length ? ` (${who.notes.length})` : ''}
				</h2>
				{#if noteSaved}
					<span
						role="status"
						class="anim-popover inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300"
					>
						<span aria-hidden="true" class="size-1.5 rounded-full bg-emerald-500"></span>
						Noted
					</span>
				{/if}
			</div>
			<form class="mt-2 flex items-end gap-1.5" onsubmit={submitNote}>
				<textarea
					bind:value={note}
					rows="1"
					class="field-sizing-content max-h-24 min-w-0 flex-1 resize-none field !py-1 text-xs"
					aria-label="Quick note"
					placeholder="Jot a note… (⌘↵)"
					onkeydown={(e) => {
						if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && note.trim()) {
							e.preventDefault();
							saveNote();
						}
					}}></textarea>
				<button
					class="btn-primary min-h-7 shrink-0 px-2.5 pointer-coarse:min-h-10"
					disabled={!note.trim()}
				>
					Add
				</button>
			</form>
			{#if who.notes.length}
				<ul class="mt-2.5 divide-y divide-slate-200/70 dark:divide-slate-800/80">
					{#each who.notes as n (n.id)}
						<li class="py-2 text-xs leading-relaxed">
							<RichText text={n.text} compactUrls />
							<p class="mt-0.5 text-[10px] muted tabular-nums">
								{dayText(n.at, now)}{n.by ? ` · suggested by ${n.by}, you approved` : ''}
							</p>
						</li>
					{/each}
				</ul>
			{:else}
				<p class="mt-2 text-xs muted">Nothing noted yet.</p>
			{/if}
		</section>

		{#if who.googleNote?.trim()}
			<section class="border-t border-hairline pt-3">
				<h2 class="eyebrow">Google note</h2>
				<p class="mt-1 text-xs leading-relaxed">
					<RichText text={who.googleNote} compactUrls />
				</p>
			</section>
		{/if}
	</div>

	<footer class="shrink-0 border-t border-hairline px-3.5 py-2.5">
		<a href={profileHref} class="btn w-full">Open full profile →</a>
	</footer>
</aside>

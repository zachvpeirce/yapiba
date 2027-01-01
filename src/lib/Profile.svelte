<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import AboutCard from '#lib/AboutCard.svelte';
	import AddTask from '#lib/AddTask.svelte';
	import Channels from '#lib/Channels.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import CopyButton from '#lib/CopyButton.svelte';
	import PersonHeader from '#lib/PersonHeader.svelte';
	import ProfileEditor from '#lib/ProfileEditor.svelte';
	import ProposalCard from '#lib/ProposalCard.svelte';
	import RichText from '#lib/RichText.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import TaskPanel from '#lib/TaskPanel.svelte';
	import { placeFor } from '#lib/place.ts';
	import { editing, type ProfileEdit } from '#lib/profileEditing.svelte.ts';
	import { blankWay, draftOf } from '#lib/profileEdit.ts';
	import { dayText, dueState, dueText, wakeText } from '#lib/rules.ts';
	import {
		addNote,
		data,
		newId,
		person,
		removeNote,
		setPersonArchived,
		setStatus
	} from '#lib/store.svelte.ts';
	import { DUE } from '#lib/style.ts';
	import { activeContactTasks, snoozedContactTasks } from '#lib/taskSignals.ts';
	import type { Task } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { id }: { id: string } = $props();
	const who = $derived(person(id));

	const now = $derived(clock.now);

	function keepPlace(node: HTMLElement) {
		const place = placeFor(untrack(() => id));
		node.scrollTop = place.profileTop ?? 0;
		const noteScroll = () => (place.profileTop = node.scrollTop);
		node.addEventListener('scroll', noteScroll, { passive: true });
		return () => node.removeEventListener('scroll', noteScroll);
	}

	// Tasks for this person
	let addingTask = $state(false);
	let openTaskId = $state<string | null>(null);
	const activeTasks = $derived(who ? activeContactTasks(data.tasks, data.people, who.id, now) : []);
	const snoozedTasks = $derived(
		who ? snoozedContactTasks(data.tasks, data.people, who.id, now) : []
	);
	const proposalTasks = $derived(activeTasks.filter((t) => t.type === 'proposal' && t.proposal));
	const regularTasks = $derived(activeTasks.filter((t) => !(t.type === 'proposal' && t.proposal)));

	function quickComplete(task: Task, event: MouseEvent) {
		event.stopPropagation();
		const tid = task.id;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		setStatus(tid, 'done');
		offerUndo(`Done: ${task.title}`, () => {
			const found = data.tasks.find((t) => t.id === tid);
			if (found) Object.assign(found, before);
		});
	}

	// Notes (add + inline edit)
	let note = $state('');
	let editingNoteId = $state('');
	let editingNoteText = $state('');

	function submitNote(event: SubmitEvent) {
		event.preventDefault();
		if (who && note.trim()) {
			addNote(who.id, note.trim());
			note = '';
		}
	}

	function saveNoteEdit(noteId: string) {
		const found = who?.notes.find((n) => n.id === noteId);
		if (found && editingNoteText.trim()) found.text = editingNoteText.trim();
		editingNoteId = '';
		editingNoteText = '';
	}

	// Editing
	const edit = $derived(editing.open?.base.id === id ? editing.open : undefined);
	let scroller = $state<HTMLElement>();

	function show(next: ProfileEdit | undefined) {
		editing.open = next;
		scroller?.scrollTo({ top: 0 });
	}

	/** Opens the form, with an empty row to fill where you asked to add one. */
	function startEdit(adding = false) {
		if (!who) return;
		const base = $state.snapshot(who);
		const draft = draftOf(base);
		if (adding) {
			draft.ways.push(blankWay(newId()));
		}
		show({ draft, base });
	}

	function archivePerson() {
		if (!who) return;
		const pid = who.id;
		setPersonArchived(pid, true);
		offerUndo('Person archived', () => setPersonArchived(pid, false));
	}
</script>

{#if !who}
	<p class="p-6 text-sm muted">
		No one here. <a
			class="font-semibold text-blue-600 underline dark:text-blue-400"
			href={resolve('/people')}
		>
			Back to People
		</a>
	</p>
{:else}
	<main class="flex h-full flex-col">
		<header class="shrink-0 border-b border-hairline surface-panel px-3.5 py-2.5">
			<div class="mx-auto w-full max-w-5xl">
				<PersonHeader
					{who}
					tab="profile"
					{addingTask}
					onaddtask={() => (addingTask = !addingTask)}
				/>
			</div>
		</header>

		<div
			bind:this={scroller}
			class="relative min-h-0 flex-1 overflow-y-auto p-4"
			{@attach keepPlace}
		>
			{#if edit}
				{#key id}
					<ProfileEditor {who} {edit} onclose={() => show(undefined)} />
				{/key}
			{:else}
				<div
					class="mx-auto grid w-full max-w-5xl grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]"
				>
					<div class="space-y-4">
						{#key who.id}
							<AboutCard {who} onedit={() => startEdit()} />
							<Channels {who} onmanual={() => startEdit(true)} />
						{/key}
						{#if !who.archivedAt}
							<button
								type="button"
								class="btn-quiet"
								title="Hides them and their tasks. Their chats stay in Messages."
								onclick={archivePerson}
							>
								Archive person
							</button>
						{/if}
					</div>

					<div class="space-y-4">
						{#if proposalTasks.length}
							<div class="space-y-2.5">
								{#each proposalTasks as task (task.id)}
									<ProposalCard {task} {who} showTitle />
								{/each}
							</div>
						{/if}

						{#if !who.archivedAt}
							<SectionCard
								title="Tasks"
								badge={regularTasks.length + snoozedTasks.length || undefined}
							>
								{#snippet actions()}
									<button
										type="button"
										class="btn-quiet min-h-7 pointer-coarse:min-h-10"
										onclick={() => (addingTask = !addingTask)}
									>
										{addingTask ? 'Cancel' : '+ Task'}
									</button>
								{/snippet}

								<div class={addingTask ? 'mb-3' : ''}>
									<AddTask personId={who.id} bind:open={addingTask} hideTrigger />
								</div>

								{#if regularTasks.length || snoozedTasks.length}
									<ul class="-my-1 divide-y divide-slate-200/70 dark:divide-slate-800/80">
										{#each regularTasks as task (task.id)}
											<li class="flex items-center gap-2 py-2">
												<button
													type="button"
													class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
													aria-haspopup="dialog"
													onclick={() => (openTaskId = task.id)}
												>
													<span
														aria-hidden="true"
														class="size-2 shrink-0 rounded-full {DUE[dueState(task.dueOn, now)]
															.dot}"
													></span>
													<span class="min-w-0 flex-1">
														<span class="block truncate text-xs font-semibold">{task.title}</span>
														{#if task.reason}
															<span class="block truncate text-[11px] muted">{task.reason}</span>
														{/if}
													</span>
													{#if task.dueOn}
														<span
															class={[
																'chip shrink-0 tabular-nums',
																DUE[dueState(task.dueOn, now)].chip
															]}
														>
															{dueText(task.dueOn, now)}
														</span>
													{/if}
												</button>
												<button
													type="button"
													class="relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-400 transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:bg-emerald-500/15 hover:text-emerald-600 dark:hover:text-emerald-400"
													title="Mark done"
													aria-label="Mark “{task.title}” done"
													onclick={(e) => quickComplete(task, e)}
												>
													✓
												</button>
											</li>
										{/each}
										{#each snoozedTasks as task (task.id)}
											<li class="flex items-center gap-2 py-2 opacity-70">
												<button
													type="button"
													class="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
													aria-haspopup="dialog"
													onclick={() => (openTaskId = task.id)}
												>
													<span aria-hidden="true" class="size-2 shrink-0 rounded-full bg-amber-400"
													></span>
													<span class="truncate text-xs font-medium">{task.title}</span>
													{#if task.snoozedUntil}
														<span class="ml-auto shrink-0 text-[11px] muted">
															Snoozed · {wakeText(task.snoozedUntil)}
														</span>
													{/if}
												</button>
											</li>
										{/each}
									</ul>
								{:else if !addingTask}
									<p class="text-xs muted">No open tasks for {who.name.given || 'them'}.</p>
								{/if}
							</SectionCard>
						{/if}

						<SectionCard
							title="Notes"
							subtitle="Private to Yapiba"
							badge={who.notes.length || undefined}
						>
							<form class="flex items-end gap-2" onsubmit={submitNote}>
								<textarea
									bind:value={note}
									rows="1"
									class="field-sizing-content max-h-28 min-w-0 flex-1 resize-none field"
									aria-label="New note"
									placeholder="Something to remember…"
									onkeydown={(e) => {
										if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && note.trim()) {
											e.preventDefault();
											e.currentTarget.form?.requestSubmit();
										}
									}}></textarea>
								<button class="btn-primary shrink-0" disabled={!note.trim()}>Add</button>
							</form>

							{#if who.notes.length}
								<ul class="mt-3 divide-y divide-slate-200/70 dark:divide-slate-800/80">
									{#each who.notes as n (n.id)}
										<li class="group py-2.5">
											{#if editingNoteId === n.id}
												<div class="space-y-1.5">
													<!-- svelte-ignore a11y_autofocus -->
													<textarea
														bind:value={editingNoteText}
														rows="3"
														class="w-full field text-xs"
														aria-label="Edit note"
														onkeydown={(e) => {
															if (e.key === 'Escape') {
																e.preventDefault();
																editingNoteId = '';
															} else if (
																(e.metaKey || e.ctrlKey) &&
																e.key === 'Enter' &&
																editingNoteText.trim()
															) {
																e.preventDefault();
																saveNoteEdit(n.id);
															}
														}}
														autofocus></textarea>
													<div class="flex justify-end gap-1.5">
														<button
															type="button"
															class="btn-quiet min-h-7 pointer-coarse:min-h-10"
															onclick={() => (editingNoteId = '')}
														>
															Cancel
														</button>
														<button
															type="button"
															class="btn-primary min-h-7 pointer-coarse:min-h-10"
															disabled={!editingNoteText.trim()}
															onclick={() => saveNoteEdit(n.id)}
														>
															Save
														</button>
													</div>
												</div>
											{:else}
												<div class="flex items-start justify-between gap-2">
													<div class="min-w-0 flex-1 text-[13px] leading-relaxed">
														<RichText text={n.text} compactUrls />
														<p class="mt-1 text-[11px] muted tabular-nums">
															{dayText(n.at, now)}{n.by
																? ` · suggested by ${n.by}, you approved`
																: ''}
														</p>
													</div>
													<div
														class="flex shrink-0 items-center gap-0.5 opacity-60 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
													>
														<CopyButton value={n.text} label="Copy note" compact />
														<button
															type="button"
															class="btn-quiet min-h-7 px-1.5 text-[11px] pointer-coarse:min-h-10"
															onclick={() => {
																editingNoteId = n.id;
																editingNoteText = n.text;
															}}
														>
															Edit
														</button>
														<button
															type="button"
															class="btn-quiet min-h-7 px-1.5 text-[11px] pointer-coarse:min-h-10"
															onclick={() => removeNote(who.id, n.id)}
														>
															Remove
														</button>
													</div>
												</div>
											{/if}
										</li>
									{/each}
								</ul>
							{:else}
								<p class="mt-2.5 text-xs muted">No notes yet.</p>
							{/if}
						</SectionCard>
					</div>
				</div>
			{/if}
		</div>
	</main>

	{#if openTaskId}
		{#key openTaskId}
			<TaskPanel taskId={openTaskId} onclose={() => (openTaskId = null)} />
		{/key}
	{/if}
{/if}

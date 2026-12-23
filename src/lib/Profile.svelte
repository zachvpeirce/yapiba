<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import AddTask from '#lib/AddTask.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import ContactDetails from '#lib/ContactDetails.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import LinkedChats from '#lib/LinkedChats.svelte';
	import PersonHeader from '#lib/PersonHeader.svelte';
	import ProposalCard from '#lib/ProposalCard.svelte';
	import RichText from '#lib/RichText.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import TaskPanel from '#lib/TaskPanel.svelte';
	import { birthdayText, isRealDate } from '#lib/people.ts';
	import { placeFor } from '#lib/place.ts';
	import { dayKey, dayText, dueText, wakeText } from '#lib/rules.ts';
	import {
		addIdentity,
		addNote,
		confirmIdentity,
		data,
		editIdentity,
		person,
		preferIdentity,
		removeIdentity,
		removeNote,
		setPersonArchived,
		setStatus,
		tierColor
	} from '#lib/store.svelte.ts';
	import { TIER_DOT, TYPE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import { activeContactTasks, snoozedContactTasks } from '#lib/taskSignals.ts';
	import { KNOWN_CHANNELS } from '#lib/channels.ts';
	import { channelState } from '#lib/channels.svelte.ts';
	import { tierNames } from '#lib/tiers.ts';
	import type { Channel, Task } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { id }: { id: string } = $props();
	const who = $derived(person(id));

	const now = $derived(clock.now);

	const months = Array.from({ length: 12 }, (_, i) =>
		new Date(2000, i, 1).toLocaleDateString(undefined, { month: 'long' })
	);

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
	const todayKey = $derived(dayKey(now));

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

	// Channels
	const channelOptions = $derived([...new Set([...channelState.available, ...KNOWN_CHANNELS])]);
	let addingChannel = $state(false);
	let channel = $state<Channel>('WhatsApp');
	let handle = $state('');
	let editing = $state({ id: '', value: '' });

	function saveHandle(event: SubmitEvent) {
		event.preventDefault();
		editIdentity(id, editing.id, editing.value);
		editing = { id: '', value: '' };
	}

	// About & Birthday progressive disclosure (stays synced if record reloads)
	let editingAbout = $state(false);
	let editingBirthday = $state(false);
	let month = $state(0);
	let day = $state<number | null>(null);
	let year = $state<number | null>(null);
	let birthdayHint = $state('');

	$effect(() => {
		const b = who?.birthday;
		if (!editingBirthday) {
			month = b?.month ?? 0;
			day = b?.day ?? null;
			year = b?.year ?? null;
		}
	});

	function saveBirthday(event: SubmitEvent) {
		event.preventDefault();
		if (!who) return;
		if (!month || !day || !isRealDate(month, day)) {
			birthdayHint = 'Pick a real month and day. Year is optional.';
			return;
		}
		who.birthday = { month, day, year: year ?? undefined };
		birthdayHint = '';
		editingBirthday = false;
	}

	function clearBirthday() {
		if (!who) return;
		const previous = who.birthday ? { ...who.birthday } : undefined;
		who.birthday = undefined;
		editingBirthday = false;
		if (previous) offerUndo('Birthday cleared', () => (who.birthday = previous));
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

		<div class="relative min-h-0 flex-1 overflow-y-auto p-4" {@attach keepPlace}>
			<div class="mx-auto grid w-full max-w-5xl items-start gap-4 xl:grid-cols-[1.2fr_1fr]">
				<!-- Left Column: Proposals, Tasks & Notes (context you act on) -->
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
													class="size-2 shrink-0 rounded-full {TYPE[task.type].dot}"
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
														Later · {wakeText(task.snoozedUntil)}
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

					<ContactDetails {who} />
				</div>

				<!-- Right Column: Relationship, Birthday, Channels -->
				<div class="space-y-4">
					<SectionCard title="Relationship & birthday">
						<div class="space-y-3">
							<div class="grid gap-3 sm:grid-cols-2">
								<label class="grid gap-1 text-xs font-semibold">
									<span class="flex items-center gap-1.5">
										<span
											aria-hidden="true"
											class="size-2 rounded-full {TIER_DOT[tierColor(who.tier)]}"
										></span>
										How close
									</span>
									<select class="field !py-1" bind:value={who.tier}>
										{#each tierNames(data.tierSettings) as t (t)}<option>{t}</option>{/each}
									</select>
								</label>

								<div class="grid gap-1 text-xs">
									<div class="flex items-center justify-between">
										<span class="font-semibold">Birthday</span>
										<button
											type="button"
											class="btn-quiet min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
											onclick={() => {
												editingBirthday = !editingBirthday;
												birthdayHint = '';
											}}
										>
											{editingBirthday ? 'Cancel' : who.birthday ? 'Edit' : 'Add'}
										</button>
									</div>
									<p class="py-1 text-xs muted">
										{who.birthday ? birthdayText(who.birthday, now) : 'Not saved yet'}
									</p>
								</div>
							</div>

							{#if editingBirthday}
								<form class="space-y-2 card-subtle p-2.5" onsubmit={saveBirthday} novalidate>
									<div class="flex flex-wrap gap-1.5">
										<select bind:value={month} class="field !py-1 max-sm:w-full" aria-label="Month">
											<option value={0}>Month</option>
											{#each months as name, index (name)}
												<option value={index + 1}>{name}</option>
											{/each}
										</select>
										<input
											bind:value={day}
											type="number"
											min="1"
											max="31"
											class="w-20 field !py-1"
											aria-label="Day"
											placeholder="Day"
										/>
										<input
											bind:value={year}
											type="number"
											min="1900"
											max="2100"
											class="w-24 field !py-1"
											aria-label="Year (optional)"
											placeholder="Year?"
										/>
									</div>
									<div class="flex items-center gap-1.5">
										<button class="btn-primary !min-h-7">Save</button>
										{#if who.birthday}
											<button type="button" class="btn-quiet !min-h-7" onclick={clearBirthday}>
												Clear
											</button>
										{/if}
										{#if birthdayHint}
											<span class="text-xs text-rose-600 dark:text-rose-400" role="status">
												{birthdayHint}
											</span>
										{/if}
									</div>
								</form>
							{/if}

							<!-- How you know them: linkified read mode + inline edit -->
							<div class="border-t border-hairline pt-2.5">
								<div class="flex items-center justify-between gap-2">
									<span class="eyebrow">How you know them</span>
									<button
										type="button"
										class="btn-quiet min-h-7 px-2 text-[11px] pointer-coarse:min-h-10"
										onclick={() => (editingAbout = !editingAbout)}
									>
										{editingAbout ? 'Done' : who.about ? 'Edit' : 'Add'}
									</button>
								</div>
								{#if editingAbout}
									<!-- svelte-ignore a11y_autofocus -->
									<input
										class="mt-1.5 w-full field !py-1"
										bind:value={who.about}
										placeholder="e.g. Climbing gym · Boulder"
										onkeydown={(e) => {
											if (e.key === 'Enter' || e.key === 'Escape') {
												e.preventDefault();
												editingAbout = false;
											}
										}}
										autofocus
									/>
								{:else if who.about}
									<p class="mt-1 text-xs leading-relaxed">
										<RichText text={who.about} compactUrls />
									</p>
								{:else}
									<p class="mt-1 text-xs muted">Nothing noted yet.</p>
								{/if}
							</div>

							<!-- Clean switches for Keep in touch cadence, Do not contact & Never needs a reply -->
							<div class="space-y-2.5 border-t border-hairline pt-2.5">
								<div class="flex items-center justify-between gap-3">
									<div>
										<p class="text-xs font-semibold">Keep in touch</p>
										<p class="text-[11px] muted">Overrides your quiet-contact rules.</p>
									</div>
									<select
										class="!min-h-7 field !py-1 text-xs"
										aria-label="Keep in touch cadence"
										value={who.keepInTouchDays === undefined ? '' : String(who.keepInTouchDays)}
										onchange={(e) => {
											const v = e.currentTarget.value;
											who.keepInTouchDays = v === '' ? undefined : Number(v);
										}}
									>
										<option value=""> As your rules say </option>
										<option value="7">Every 7 days</option>
										<option value="14">Every 14 days</option>
										<option value="30">Every 30 days</option>
										<option value="60">Every 60 days</option>
										<option value="90">Every 90 days</option>
										<option value="180">Every 180 days</option>
										<option value="0">Never</option>
									</select>
								</div>
								<div class="flex items-center justify-between gap-3">
									<div>
										<p class="text-xs font-semibold">Do not contact</p>
										<p class="text-[11px] muted">Stops reach-outs, follow-ups, and drafts.</p>
									</div>
									<Switch
										checked={!!who.doNotContact}
										label="Do not contact"
										onchange={() => (who.doNotContact = !who.doNotContact || undefined)}
									/>
								</div>
								<div class="flex items-center justify-between gap-3">
									<div>
										<p class="text-xs font-semibold">Never needs a reply</p>
										<p class="text-[11px] muted">Their chats will not surface as unanswered.</p>
									</div>
									<Switch
										checked={!!who.noReplies}
										label="Never needs a reply"
										onchange={() => (who.noReplies = !who.noReplies || undefined)}
									/>
								</div>
							</div>
						</div>
					</SectionCard>

					<SectionCard
						title="Channels"
						subtitle={sync.google ? 'Chat IDs also sync with Google Contacts' : undefined}
						badge={who.identities.length || undefined}
					>
						{#snippet actions()}
							<button
								type="button"
								class="btn-quiet !min-h-7"
								onclick={() => (addingChannel = !addingChannel)}
							>
								{addingChannel ? 'Cancel' : '+ Channel'}
							</button>
						{/snippet}

						{#if addingChannel}
							<form
								class="mb-3 flex flex-wrap gap-1.5 card-subtle p-2"
								onsubmit={(e) => {
									e.preventDefault();
									if (handle.trim()) {
										addIdentity(who.id, channel, handle.trim());
										handle = '';
										addingChannel = false;
									}
								}}
							>
								<select bind:value={channel} class="field !py-1" aria-label="Channel">
									{#each channelOptions as c (c)}<option>{c}</option>{/each}
								</select>
								<!-- svelte-ignore a11y_autofocus -->
								<input
									bind:value={handle}
									class="min-w-32 flex-1 field !py-1"
									aria-label="Number, username or address"
									placeholder="Handle or number"
									autofocus
								/>
								<button class="btn-primary !min-h-8" disabled={!handle.trim()}>Add</button>
							</form>
						{/if}

						<ul class="-my-1 divide-y divide-slate-200/70 dark:divide-slate-800/80">
							{#each who.identities as i (i.id)}
								<li class="py-2.5">
									<div class="flex flex-wrap items-center gap-2">
										<div class="min-w-0 flex-1">
											<div class="flex flex-wrap items-center gap-1.5">
												<ChannelIcon channel={i.channel} text={i.channel} />
												{#if i.preferred}
													<span class="pill-clause text-[10px]">★ Preferred</span>
												{/if}
												{#if !i.confirmed}
													<span
														class="chip bg-sky-500/12 text-sky-700 ring-1 ring-sky-500/25 ring-inset dark:text-sky-300"
													>
														Unconfirmed
													</span>
												{/if}
											</div>
											<div class="mt-1 flex items-center gap-1.5">
												<span class="truncate text-xs muted">{i.handle}</span>
												<CopyButton value={i.handle} label="Copy handle" compact />
											</div>
										</div>
										<div class="flex flex-wrap items-center gap-1">
											{#if !i.confirmed}
												<button
													class="btn-primary !min-h-7"
													onclick={() => confirmIdentity(who.id, i.id)}
												>
													Yes, this is them
												</button>
											{/if}
											{#if !i.preferred}
												<button
													class="btn-quiet !min-h-7"
													onclick={() => preferIdentity(who.id, i.id)}
												>
													Prefer
												</button>
											{/if}
											<button
												class="btn-quiet !min-h-7"
												onclick={() => (editing = { id: i.id, value: i.handle })}
											>
												Edit
											</button>
											<button
												class="btn-quiet !min-h-7"
												onclick={() => removeIdentity(who.id, i.id)}
											>
												Remove
											</button>
										</div>
									</div>
									{#if editing.id === i.id}
										<form class="mt-2 flex flex-wrap gap-1.5 card-subtle p-2" onsubmit={saveHandle}>
											<!-- svelte-ignore a11y_autofocus -->
											<input
												bind:value={editing.value}
												class="min-w-32 flex-1 field !py-1"
												aria-label="{i.channel} handle"
												autofocus
											/>
											<button class="btn-primary !min-h-7" disabled={!editing.value.trim()}>
												Save
											</button>
											<button
												type="button"
												class="btn-quiet !min-h-7"
												onclick={() => (editing = { id: '', value: '' })}
											>
												Cancel
											</button>
											<p class="w-full text-[11px] muted">
												Chats that matched only the old value are unlinked.
											</p>
										</form>
									{/if}
								</li>
							{:else}
								<li class="py-2 text-xs muted">No channels added yet.</li>
							{/each}
						</ul>

						{#key who.id}<LinkedChats personId={who.id} />{/key}
					</SectionCard>

					{#if !who.archivedAt}
						<div class="flex items-center justify-between px-1 pt-1 text-xs muted">
							<span>
								Hides them and their tasks. Their chats stay in Messages. Restorable any time.
							</span>
							<button class="btn-quiet shrink-0" onclick={archivePerson}>Archive person</button>
						</div>
					{/if}
				</div>
			</div>
		</div>
	</main>

	{#if openTaskId}
		{#key openTaskId}
			<TaskPanel taskId={openTaskId} onclose={() => (openTaskId = null)} />
		{/key}
	{/if}
{/if}

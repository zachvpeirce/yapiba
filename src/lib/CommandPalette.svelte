<!--
	Global Quick Jump & Fast Capture (Cmd/Ctrl+K).
	Lets you jump to any person, task, or section, or capture a task or note in under 10 seconds
	without leaving your current screen.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Avatar from '#lib/Avatar.svelte';
	import { displayName } from '#lib/contact.ts';
	import { dueText, isActive, unarchived, urgency, type Snooze } from '#lib/rules.ts';
	import { nameRank, nameWords, searchTerms, widen } from '#lib/search.ts';
	import { addNote, addTask, data, person, setTaskArchived } from '#lib/store.svelte.ts';
	import { TYPE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import type { Priority } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		open = $bindable(false),
		onopentask,
		onopenshortcuts
	}: {
		open: boolean;
		onopentask?: (taskId: string) => void;
		onopenshortcuts?: () => void;
	} = $props();

	let mode = $state<'jump' | 'task' | 'note'>('jump');
	let query = $state('');
	let active = $state(0);
	let dialog = $state<HTMLDialogElement>();
	let searchInput = $state<HTMLInputElement>();
	let listEl = $state<HTMLDivElement>();

	// Quick capture: task
	let taskTitle = $state('');
	let taskDescription = $state('');
	let taskPerson = $state('');
	let taskPriority = $state<Priority>('Medium');
	let taskRemind = $state<Snooze | ''>('');

	// Quick capture: note
	let notePerson = $state('');
	let noteText = $state('');

	$effect(() => {
		if (open) {
			mode = 'jump';
			query = '';
			active = 0;
			dialog?.showModal();
			queueMicrotask(() => searchInput?.focus());
		} else if (dialog?.open) {
			dialog.close();
		}
	});

	const now = $derived(new Date());
	const activePeople = $derived(
		data.people
			.filter((p) => !p.archivedAt)
			.sort((a, b) => displayName(a).localeCompare(displayName(b)))
	);

	type CommandItem = {
		id: string;
		group: 'Actions' | 'Go to' | 'People' | 'Tasks';
		label: string;
		hint?: string;
		avatar?: string;
		dot?: string;
		run: () => void;
	};

	const items = $derived.by((): CommandItem[] => {
		const q = query.trim().toLowerCase();
		const list: CommandItem[] = [];

		const quickActions: CommandItem[] = [
			{
				id: 'act-task',
				group: 'Actions',
				label: q ? `New task: “${query.trim()}”` : 'New task…',
				run: () => {
					taskTitle = query.trim();
					taskDescription = '';
					taskPerson = '';
					taskPriority = 'Medium';
					taskRemind = '';
					mode = 'task';
				}
			},
			{
				id: 'act-note',
				group: 'Actions',
				label: 'Add a note about someone…',
				run: () => {
					notePerson = activePeople[0]?.id ?? '';
					noteText = query.trim();
					mode = 'note';
				}
			}
		];

		const navItems: CommandItem[] = [
			{
				id: 'nav-tasks',
				group: 'Go to',
				label: 'Tasks',
				hint: 'Board & list',
				run: () => navigate(resolve('/tasks'))
			},
			{
				id: 'nav-messages',
				group: 'Go to',
				label: 'Messages',
				hint: 'Unified inbox',
				run: () => navigate(resolve('/messages'))
			},
			{
				id: 'nav-people',
				group: 'Go to',
				label: 'People',
				hint: 'Contacts',
				run: () => navigate(resolve('/people'))
			},
			{
				id: 'nav-channels',
				group: 'Go to',
				label: 'Settings · Channels',
				hint: 'Beeper & switches',
				run: () => navigate(resolve('/settings/channels'))
			},
			{
				id: 'nav-notifications',
				group: 'Go to',
				label: 'Settings · Notifications',
				hint: 'Sound, desktop & tab alerts',
				run: () => navigate(resolve('/settings/notifications'))
			},
			...(sync.sample
				? [
						{
							id: 'nav-rules',
							group: 'Go to' as const,
							label: 'Settings · Rules',
							hint: 'Practice preview',
							run: () => navigate(resolve('/settings/rules'))
						}
					]
				: []),
			{
				id: 'nav-agents',
				group: 'Go to',
				label: 'Settings · Agents',
				hint: 'MCP tokens & log',
				run: () => navigate(resolve('/settings/agents'))
			},
			{
				id: 'nav-google',
				group: 'Go to',
				label: 'Settings · Contacts',
				hint: 'Two-way sync',
				run: () => navigate(resolve('/settings/contacts'))
			},
			...(onopenshortcuts
				? [
						{
							id: 'nav-help',
							group: 'Go to' as const,
							label: 'Shortcuts & symbols',
							hint: 'Help (?)',
							run: () => {
								close();
								onopenshortcuts();
							}
						}
					]
				: [])
		];

		// Names first, so someone who is only mentioned never pushes them off the list.
		const fullName = (p: (typeof activePeople)[number]) => `${displayName(p)} ${p.nickname ?? ''}`;
		const terms = widen(searchTerms(q), nameWords(activePeople.map(fullName)));
		const rank = (p: (typeof activePeople)[number]) =>
			nameRank(fullName(p), terms) ??
			([p.about, p.tier, ...p.labels].some((v) => v.toLowerCase().includes(q)) ? 2 : undefined);
		const peopleMatches: CommandItem[] = (
			q
				? activePeople
						.map((p) => ({ p, at: rank(p) }))
						.filter((found) => found.at !== undefined)
						.sort((a, b) => a.at! - b.at!)
						.map((found) => found.p)
				: activePeople
		)
			.slice(0, q ? 6 : 3)
			.map((p) => ({
				id: `p-${p.id}`,
				group: 'People',
				label: displayName(p),
				hint: p.about ? `${p.tier} · ${p.about}` : p.tier,
				avatar: displayName(p),
				run: () => navigate(resolve('/thread/[id]', { id: p.id }))
			}));

		const taskMatches: CommandItem[] = unarchived(data.tasks, data.people)
			.filter((t) => isActive(t, now))
			.sort(urgency(now))
			.filter(
				(t) =>
					!q ||
					t.title.toLowerCase().includes(q) ||
					t.reason.toLowerCase().includes(q) ||
					(t.personId && displayName(person(t.personId)!).toLowerCase().includes(q))
			)
			.slice(0, q ? 6 : 3)
			.map((t) => ({
				id: `t-${t.id}`,
				group: 'Tasks',
				label: t.title,
				hint: t.dueOn ? dueText(t.dueOn, now) : t.reason || TYPE[t.type].label,
				dot: TYPE[t.type].dot,
				run: () => {
					close();
					if (onopentask) onopentask(t.id);
					else goto(resolve('/tasks'));
				}
			}));

		if (q) {
			list.push(...peopleMatches, ...taskMatches);
			list.push(
				...navItems.filter(
					(n) => n.label.toLowerCase().includes(q) || n.hint?.toLowerCase().includes(q)
				)
			);
			list.push(...quickActions);
		} else {
			list.push(...quickActions, ...peopleMatches, ...taskMatches);
		}
		return list;
	});

	$effect(() => {
		void items;
		active = 0;
	});

	$effect(() => {
		if (!open || mode !== 'jump') return;
		const id = items[active]?.id;
		if (!id) return;
		queueMicrotask(() => {
			listEl?.querySelector<HTMLElement>(`#cp-opt-${CSS.escape(id)}`)?.scrollIntoView({
				block: 'nearest'
			});
		});
	});

	function close() {
		open = false;
	}

	function navigate(href: string) {
		close();
		goto(href);
	}

	function keydown(event: KeyboardEvent) {
		if (mode !== 'jump') {
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				mode = 'jump';
				queueMicrotask(() => searchInput?.focus());
			}
			return;
		}
		if (!items.length) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			active = (active + 1) % items.length;
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			active = (active - 1 + items.length) % items.length;
		} else if (event.key === 'Enter' && document.activeElement === searchInput) {
			event.preventDefault();
			items[active]?.run();
		}
	}

	function submitTask(event: SubmitEvent) {
		event.preventDefault();
		const trimmed = taskTitle.trim();
		if (!trimmed) return;
		const id = addTask(trimmed, {
			reason: taskDescription.trim() || undefined,
			personId: taskPerson || undefined,
			priority: taskPriority,
			remind: taskRemind || undefined
		});
		// Archived, not removed: it may be saved by now, and nothing here deletes a task.
		offerUndo(`Task added: ${trimmed}`, () => setTaskArchived(id, true));
		close();
	}

	function submitNote(event: SubmitEvent) {
		event.preventDefault();
		const trimmed = noteText.trim();
		if (!notePerson || !trimmed) return;
		const notedFor = notePerson;
		const who = person(notedFor);
		addNote(notedFor, trimmed);
		const created = who?.notes[0];
		if (who && created) {
			offerUndo(`Note saved for ${displayName(who)}`, () => {
				// Looked up again: the records may have been reloaded since.
				const notes = person(notedFor)?.notes ?? [];
				const idx = notes.findIndex((n) => n.id === created.id);
				if (idx >= 0) notes.splice(idx, 1);
			});
		}
		close();
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={dialog}
	onclose={() => (open = false)}
	oncancel={(e) => {
		if (mode !== 'jump') {
			e.preventDefault();
			mode = 'jump';
			queueMicrotask(() => searchInput?.focus());
		}
	}}
	onkeydown={keydown}
	onclick={(e) => e.target === dialog && close()}
	aria-label="Quick jump and capture"
	class="m-auto mt-[12vh] w-[calc(100%-1.5rem)] max-w-lg overflow-hidden card !rounded-[14px] p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px] dark:text-slate-100"
>
	{#if mode === 'jump'}
		<div class="flex items-center gap-2 border-b border-hairline px-3.5 py-2.5">
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				class="size-4 shrink-0 fill-none stroke-current stroke-2 text-slate-400"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<circle cx="11" cy="11" r="7" />
				<path d="M20 20l-3.5-3.5" />
			</svg>
			<input
				bind:this={searchInput}
				bind:value={query}
				type="search"
				role="combobox"
				aria-expanded="true"
				aria-controls="cp-listbox"
				aria-autocomplete="list"
				aria-activedescendant={items[active] ? `cp-opt-${items[active].id}` : undefined}
				class="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-slate-400 sm:text-sm"
				aria-label="Jump to person, task, or section"
				placeholder="Jump to person, task, section, or type a new task…"
			/>
			<span class="kbd max-sm:hidden">ESC</span>
		</div>
		<div
			bind:this={listEl}
			id="cp-listbox"
			role="listbox"
			aria-label="Quick jump results"
			class="max-h-[55vh] overflow-y-auto p-1.5 pb-3"
		>
			{#each items as item, idx (item.id)}
				{@const prev = items[idx - 1]}
				{#if !prev || prev.group !== item.group}
					<p class="px-2.5 pt-2 pb-1 eyebrow" role="presentation">{item.group}</p>
				{/if}
				<button
					id="cp-opt-{item.id}"
					type="button"
					role="option"
					aria-selected={idx === active}
					class={[
						'flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
						idx === active
							? 'bg-blue-600 text-white'
							: 'hover:bg-slate-100 dark:hover:bg-slate-800/80'
					]}
					onmouseenter={() => (active = idx)}
					onclick={item.run}
				>
					{#if item.avatar}
						<Avatar name={item.avatar} size="sm" />
					{:else if item.dot}
						<span class="size-2 shrink-0 rounded-full {item.dot}"></span>
					{:else}
						<span
							aria-hidden="true"
							class={[
								'flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-bold',
								idx === active
									? 'bg-white/20 text-white'
									: 'bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
							]}
						>
							{item.group === 'Actions' ? '+' : '→'}
						</span>
					{/if}
					<span class="min-w-0 flex-1 truncate font-medium">{item.label}</span>
					{#if item.hint}
						<span
							class={[
								'max-w-[45%] shrink-0 truncate text-xs',
								idx === active ? 'text-white/80' : 'muted'
							]}
						>
							{item.hint}
						</span>
					{/if}
				</button>
			{:else}
				<p class="px-3 py-6 text-center text-xs muted">Nothing matches “{query}”.</p>
			{/each}
		</div>
		<footer class="border-t border-hairline px-3.5 py-2 text-[11px] muted">
			<span>↑↓ navigate · Enter open · Type for sections</span>
		</footer>
	{:else if mode === 'task'}
		<form class="p-4" onsubmit={submitTask}>
			<div class="flex items-center justify-between">
				<h2 class="text-sm font-bold">Quick capture · Task</h2>
				<button
					type="button"
					class="btn-quiet min-h-7 pointer-coarse:min-h-10"
					onclick={() => (mode = 'jump')}
				>
					‹ Back
				</button>
			</div>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				bind:value={taskTitle}
				class="mt-3 w-full field font-semibold"
				maxlength="500"
				placeholder="Task title…"
				aria-label="Task title"
				autofocus
				required
			/>
			<textarea
				bind:value={taskDescription}
				rows="2"
				maxlength="2000"
				class="mt-2 field-sizing-content max-h-28 w-full resize-none field text-xs leading-relaxed"
				placeholder="Description or links (optional)…"
				aria-label="Task description"
				onkeydown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && taskTitle.trim()) {
						e.preventDefault();
						e.currentTarget.form?.requestSubmit();
					}
				}}></textarea>
			<div class="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
				<select bind:value={taskPerson} class="field" aria-label="About whom">
					<option value="">No person</option>
					{#each activePeople as p (p.id)}
						<option value={p.id}>{displayName(p)}</option>
					{/each}
				</select>
				<select bind:value={taskPriority} class="field" aria-label="Priority">
					<option value="High">High priority</option>
					<option value="Medium">Medium priority</option>
					<option value="Low">Low priority</option>
				</select>
				<select bind:value={taskRemind} class="field" aria-label="Remind me">
					<option value="">Now</option>
					<option value="later">Later today</option>
					<option value="tomorrow">Tomorrow</option>
					<option value="next-week">Next week</option>
				</select>
			</div>
			<div class="mt-3 flex justify-end gap-2">
				<button type="button" class="btn-quiet" onclick={close}>Cancel</button>
				<button class="btn-primary" disabled={!taskTitle.trim()}>Add task</button>
			</div>
		</form>
	{:else}
		<form class="p-4" onsubmit={submitNote}>
			<div class="flex items-center justify-between">
				<h2 class="text-sm font-bold">Quick capture · Note</h2>
				<button
					type="button"
					class="btn-quiet min-h-7 pointer-coarse:min-h-10"
					onclick={() => (mode = 'jump')}
				>
					‹ Back
				</button>
			</div>
			<select bind:value={notePerson} class="mt-3 w-full field" aria-label="Person" required>
				{#each activePeople as p (p.id)}
					<option value={p.id}>{displayName(p)} ({p.tier})</option>
				{/each}
			</select>
			<!-- svelte-ignore a11y_autofocus -->
			<textarea
				bind:value={noteText}
				rows="3"
				class="mt-2 w-full field"
				placeholder="Something to remember…"
				aria-label="Note text"
				onkeydown={(e) => {
					if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && notePerson && noteText.trim()) {
						e.preventDefault();
						e.currentTarget.form?.requestSubmit();
					}
				}}
				autofocus
				required></textarea>
			<div class="mt-3 flex justify-end gap-2">
				<button type="button" class="btn-quiet" onclick={close}>Cancel</button>
				<button class="btn-primary" disabled={!notePerson || !noteText.trim()}>Save note</button>
			</div>
		</form>
	{/if}
</dialog>

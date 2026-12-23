<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import Avatar from '#lib/Avatar.svelte';
	import { AGENTS, ME, assigneeName } from '#lib/agents.ts';
	import { clock } from '#lib/clock.svelte.ts';
	import { displayName } from '#lib/contact.ts';
	import NewTaskDialog from '#lib/NewTaskDialog.svelte';
	import TaskPanel from '#lib/TaskPanel.svelte';
	import {
		columnOf,
		dayKey,
		dueText,
		isClosed,
		matches,
		unarchived,
		urgency,
		wakeText,
		type Column,
		type Filter
	} from '#lib/rules.ts';
	import { data, person, setStatus, snooze } from '#lib/store.svelte.ts';
	import { AGENT_CHIP, DRAFT_CHIP, PRIORITY, TYPE } from '#lib/style.ts';
	import type { Priority, Task, TaskType } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	const ACTIVE_COLUMNS: [Column, string, string][] = [
		['todo', 'To do', 'bg-blue-600'],
		['doing', 'Doing', 'bg-sky-500'],
		['later', 'Later', 'bg-amber-400']
	];
	const CLOSED_COLUMNS: [Column, string, string][] = [
		['done', 'Done', 'bg-emerald-500'],
		['wont-do', 'Won’t do', 'bg-slate-400']
	];
	const ALL_COLUMNS = [...ACTIVE_COLUMNS, ...CLOSED_COLUMNS];

	const DROP_HINTS: Record<Column, string> = {
		todo: 'Drop into To do',
		doing: 'Drop to start working',
		later: 'Tuck away until tomorrow',
		done: 'Drop to mark done',
		'wont-do': 'Drop to set aside'
	};

	const types: [TaskType, string][] = [
		['reply', 'Replies'],
		['follow-up', 'Follow-ups'],
		['reach-out', 'Reach-outs'],
		['identity', 'Identity checks'],
		['own', 'My tasks'],
		['proposal', 'Proposed']
	];
	const priorities: Priority[] = ['High', 'Medium', 'Low'];

	// Shared visibility-aware minute clock so snoozed tasks and kind due dates stay fresh.
	const now = $derived(clock.now);

	// On desktop (>= lg), collapsed Done / Won't do rails avoid mounting closed task cards.
	let isDesktop = $state(false);
	onMount(() => {
		if (typeof matchMedia === 'undefined') return;
		const mq = matchMedia('(min-width: 1024px)');
		const syncDesktop = () => (isDesktop = mq.matches);
		syncDesktop();
		mq.addEventListener('change', syncDesktop);
		return () => mq.removeEventListener('change', syncDesktop);
	});

	let view = $state<'board' | 'list'>('board');
	let adding = $state(false);
	let showFilters = $state(false);
	let showArchived = $state(false);
	let search = $state('');
	let searchInput = $state<HTMLInputElement>();
	let filter = $state<Filter>({ type: 'all', priority: 'all', assignee: 'all' });
	let personFilter = $state('all');
	// A notification about one task opens it.
	let open = $state<string | null>(page.url.searchParams.get('task'));
	let focusedId = $state<string | null>(null);

	// Tactile confirmation state: where a card just settled, and Done rail celebration pulse.
	let settled = $state<{ id: string; tone: 'done' | 'accent' } | null>(null);
	let settledTimer: ReturnType<typeof setTimeout> | undefined;
	let donePulse = $state(0);

	// Closed columns collapse into a sleek right-hand rail on desktop so active work gets full width.
	let expandedClosed = $state<Record<'done' | 'wont-do', boolean>>({
		done: false,
		'wont-do': false
	});
	let showClosedList = $state(false);

	// Drag-and-drop state
	let dragging = $state<string | null>(null);
	let dropOver = $state<Column | null>(null);

	const archived = $derived(data.tasks.filter((t) => t.archivedAt));
	const pool = $derived(showArchived ? archived : unarchived(data.tasks, data.people));
	const activeFilterCount = $derived(
		(filter.type !== 'all' ? 1 : 0) +
			(filter.priority !== 'all' ? 1 : 0) +
			(filter.assignee !== 'all' ? 1 : 0) +
			(personFilter !== 'all' ? 1 : 0) +
			(search.trim() ? 1 : 0)
	);
	const filtering = $derived(activeFilterCount > 0);

	const shown = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return pool.filter((t) => {
			if (!matches(t, filter)) return false;
			if (personFilter !== 'all' && t.personId !== personFilter) return false;
			if (!q) return true;
			const who = t.personId ? person(t.personId) : undefined;
			return (
				t.title.toLowerCase().includes(q) ||
				t.reason.toLowerCase().includes(q) ||
				(who ? displayName(who).toLowerCase().includes(q) : false)
			);
		});
	});

	const assignees = [ME, ...AGENTS.map((a) => a.id)];
	const byColumn = $derived(
		Object.fromEntries(
			ALL_COLUMNS.map(([key]) => [
				key,
				shown.filter((t) => columnOf(t, now) === key).sort(urgency(now))
			])
		) as Record<Column, Task[]>
	);
	const orderedVisible = $derived([
		...byColumn.todo,
		...byColumn.doing,
		...byColumn.later,
		...(expandedClosed.done || showClosedList ? byColumn.done : []),
		...(expandedClosed['wont-do'] || showClosedList ? byColumn['wont-do'] : [])
	]);
	const allClear = $derived(
		!filtering && !showArchived && byColumn.todo.length === 0 && byColumn.doing.length === 0
	);
	const people = $derived(
		data.people
			.filter((p) => !p.archivedAt)
			.sort((a, b) => displayName(a).localeCompare(displayName(b)))
	);

	function markSettled(id: string, tone: 'done' | 'accent' = 'accent') {
		clearTimeout(settledTimer);
		settled = { id, tone };
		settledTimer = setTimeout(() => (settled = null), 900);
	}

	function pulseDone() {
		donePulse += 1;
	}

	function clearFilters() {
		filter = { type: 'all', priority: 'all', assignee: 'all' };
		personFilter = 'all';
		search = '';
	}

	/** Dragging between columns. Dropping on Later means tomorrow. Always reversible via Undo. */
	function move(id: string, to: Column) {
		const task = data.tasks.find((t) => t.id === id);
		if (!task) return;
		const before = { status: task.status, snoozedUntil: task.snoozedUntil };
		const title = task.title;

		if (to === 'later') snooze(id, 'tomorrow');
		else setStatus(id, to);

		markSettled(id, to === 'done' ? 'done' : 'accent');
		if (to === 'done') pulseDone();

		const label =
			to === 'done'
				? `Done: ${title}`
				: to === 'later'
					? `Tucked away until tomorrow`
					: to === 'wont-do'
						? `Set aside: ${title}`
						: to === 'doing'
							? `Moved to Doing`
							: `Moved to To do`;

		offerUndo(
			label,
			() => {
				const found = data.tasks.find((t) => t.id === id);
				if (found) {
					Object.assign(found, before);
					markSettled(id, 'accent');
				}
			},
			{ tone: to === 'done' ? 'done' : 'default' }
		);
	}

	function drop(event: DragEvent, column: Column) {
		event.preventDefault();
		const task = data.tasks.find((t) => t.id === dragging);
		if (task && columnOf(task, now) !== column) move(task.id, column);
		dragging = null;
		dropOver = null;
	}

	async function openSearch() {
		showFilters = true;
		await tick();
		searchInput?.focus();
		searchInput?.select();
	}

	function shortcut(event: KeyboardEvent) {
		if (open || adding || event.metaKey || event.ctrlKey || event.altKey) return;
		const tag = (event.target as HTMLElement | null)?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
			if (event.key === 'Escape' && showFilters) {
				(event.target as HTMLElement).blur();
			}
			return;
		}
		if (event.key === 'n') {
			event.preventDefault();
			adding = true;
			return;
		}
		if (event.key === '/') {
			event.preventDefault();
			openSearch();
			return;
		}
		if (event.key === 'v') {
			event.preventDefault();
			view = view === 'board' ? 'list' : 'board';
			return;
		}
		if ((event.key === 'j' || event.key === 'ArrowDown') && orderedVisible.length) {
			event.preventDefault();
			const idx = orderedVisible.findIndex((t) => t.id === focusedId);
			const next = orderedVisible[(idx + 1) % orderedVisible.length];
			focusedId = next.id;
			const el = document.querySelector<HTMLElement>(`[data-task-card="${CSS.escape(next.id)}"]`);
			el?.scrollIntoView({ block: 'nearest' });
			el?.focus({ preventScroll: true });
			return;
		}
		if ((event.key === 'k' || event.key === 'ArrowUp') && orderedVisible.length) {
			event.preventDefault();
			const idx = orderedVisible.findIndex((t) => t.id === focusedId);
			const prev = orderedVisible[idx <= 0 ? orderedVisible.length - 1 : idx - 1];
			focusedId = prev.id;
			const el = document.querySelector<HTMLElement>(`[data-task-card="${CSS.escape(prev.id)}"]`);
			el?.scrollIntoView({ block: 'nearest' });
			el?.focus({ preventScroll: true });
			return;
		}
		if (event.key === 'Enter' && focusedId) {
			const target = event.target as HTMLElement | null;
			if (target?.dataset.taskCard === focusedId) return;
			const exists = orderedVisible.some((t) => t.id === focusedId);
			if (exists) {
				event.preventDefault();
				open = focusedId;
			}
			return;
		}
		if (event.key === 'Escape' && focusedId) {
			focusedId = null;
		}
	}

	const hasDraft = (task: Task) =>
		data.drafts.some((d) => d.conversationId === task.conversationId);

	const todayKey = $derived(dayKey(now));
	const dueChipStyle = (due: string) =>
		due <= todayKey
			? 'bg-amber-500/15 text-amber-800 ring-1 ring-inset ring-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300'
			: 'bg-slate-500/10 text-slate-600 dark:bg-slate-500/15 dark:text-slate-300';
</script>

<svelte:window onkeydown={shortcut} />

<!-- Calm, single-row header with progressive disclosure for filters and quick-add -->
<header class="shrink-0 border-b border-hairline surface-panel px-4 py-2.5">
	<div class="flex flex-wrap items-center gap-2">
		<h1 class="text-base font-extrabold tracking-tight">Tasks</h1>

		<!-- Board / List view switcher -->
		<div
			class="flex rounded-lg border border-hairline bg-slate-100/80 p-0.5 dark:bg-slate-900"
			role="group"
			aria-label="View"
		>
			<button
				type="button"
				aria-pressed={view === 'board'}
				title="Board view (V)"
				class={[
					'cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
					view === 'board'
						? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
						: 'muted hover:text-slate-900 dark:hover:text-white'
				]}
				onclick={() => (view = 'board')}
			>
				Board
			</button>
			<button
				type="button"
				aria-pressed={view === 'list'}
				title="List view (V)"
				class={[
					'cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
					view === 'list'
						? 'bg-white text-slate-900 shadow-xs dark:bg-slate-800 dark:text-white'
						: 'muted hover:text-slate-900 dark:hover:text-white'
				]}
				onclick={() => (view = 'list')}
			>
				List
			</button>
		</div>

		<div class="ml-auto flex flex-wrap items-center gap-1.5">
			{#if filtering}
				<span class="text-xs muted tabular-nums">{shown.length} of {pool.length}</span>
				<button class="btn-quiet min-h-8" onclick={clearFilters}>Clear</button>
			{/if}

			<button
				type="button"
				class="btn-quiet min-h-8 px-2 lg:hidden"
				aria-label="Quick jump and capture"
				onclick={() => window.dispatchEvent(new CustomEvent('yap:quickjump'))}
			>
				+ Quick
			</button>

			<button
				type="button"
				class="toggle pr-3 pl-2.5 tabular-nums"
				aria-pressed={showFilters || filtering}
				aria-expanded={showFilters}
				title="Filter and search tasks (/)"
				onclick={() => (showFilters = !showFilters)}
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					class="size-3.5 fill-none stroke-current stroke-2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M4 6h16M7 12h10M10 18h4" />
				</svg>
				Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
			</button>

			{#if archived.length || showArchived}
				<button
					type="button"
					class={[showArchived ? 'btn-primary' : 'btn', 'tabular-nums']}
					aria-pressed={showArchived}
					onclick={() => (showArchived = !showArchived)}
				>
					Archived ({archived.length})
				</button>
			{/if}

			<button
				type="button"
				class="btn-primary"
				aria-haspopup="dialog"
				onclick={() => (adding = true)}
			>
				<span>+ New task</span>
				<span class="kbd !border-white/25 !bg-white/15 !text-white max-sm:hidden">N</span>
			</button>
		</div>
	</div>

	<!-- Progressive disclosure: filter strip only when opened -->
	{#if showFilters}
		<div
			class="anim-popover mt-2.5 space-y-1.5 border-t border-hairline pt-2.5 sm:flex sm:flex-wrap sm:items-center sm:gap-1.5 sm:space-y-0"
			role="group"
			aria-label="Filter tasks"
		>
			<input
				bind:this={searchInput}
				bind:value={search}
				type="search"
				class="w-full field !py-1 sm:max-w-56 sm:min-w-44 sm:flex-1"
				aria-label="Search tasks"
				placeholder="Search title, note, or person…"
			/>
			<div class="grid grid-cols-2 gap-1.5 sm:contents">
				<select bind:value={filter.type} class="field !py-1" aria-label="Task type">
					<option value="all">All types</option>
					{#each types as [value, label] (value)}<option {value}>{label}</option>{/each}
				</select>
				<select bind:value={filter.priority} class="field !py-1" aria-label="Show priority">
					<option value="all">Any priority</option>
					{#each priorities as p (p)}<option value={p}>{p}</option>{/each}
				</select>
				<select bind:value={personFilter} class="field !py-1" aria-label="Filter by person">
					<option value="all">Anyone</option>
					{#each people as p (p.id)}<option value={p.id}>{displayName(p)}</option>{/each}
				</select>
				<select bind:value={filter.assignee} class="field !py-1" aria-label="Assigned to">
					<option value="all">Anyone assigned</option>
					{#each assignees as a (a)}<option value={a}>{assigneeName(a)}</option>{/each}
				</select>
			</div>
		</div>
	{/if}
</header>

{#if showArchived}
	<p
		class="flex items-center gap-2 border-b border-hairline bg-amber-500/10 px-4 py-2 text-xs font-semibold"
		role="status"
	>
		Showing archived tasks. Open any task to restore it.
		<button class="btn !min-h-7" onclick={() => (showArchived = false)}>
			Back to active board
		</button>
	</p>
{/if}

{#snippet taskCard(task: Task, columnKey: Column)}
	{@const who = task.personId ? person(task.personId) : undefined}
	{@const isSettled = settled?.id === task.id}
	<li
		draggable="true"
		ondragstart={(e) => {
			dragging = task.id;
			e.dataTransfer?.setData('text/plain', task.id);
		}}
		ondragend={() => {
			dragging = null;
			dropOver = null;
		}}
		class={[
			dragging === task.id && 'scale-[0.98] opacity-40 transition-[transform,opacity] duration-150'
		]}
	>
		<button
			data-task-card={task.id}
			class={[
				'relative block w-full cursor-pointer card border-l-[3px] p-2.5 text-left transition-[border-color,box-shadow,background-color] duration-150 hover:border-blue-500/70 hover:shadow-sm',
				TYPE[task.type].bar,
				isClosed(task) && 'opacity-65',
				open === task.id && 'ring-2 ring-blue-500',
				focusedId === task.id && open !== task.id && 'ring-2 ring-blue-500/50',
				isSettled && (settled?.tone === 'done' ? 'anim-card-settle' : 'anim-card-settle-accent')
			]}
			aria-haspopup="dialog"
			onclick={() => {
				focusedId = task.id;
				open = task.id;
			}}
		>
			<span class="flex items-start gap-2">
				<span
					class={[
						'min-w-0 flex-1 text-[13px] leading-snug font-semibold break-words',
						task.status === 'wont-do' && 'line-through'
					]}
				>
					{task.title}
				</span>
				{#if who}
					<span title={displayName(who)}>
						<Avatar name={displayName(who)} size="sm" />
						<span class="sr-only">{displayName(who)}</span>
					</span>
				{/if}
			</span>
			{#if task.reason}
				<span
					class="mt-1 line-clamp-3 block text-xs leading-relaxed break-words text-slate-600 dark:text-slate-300"
				>
					{task.reason}
				</span>
			{/if}
			<span class="mt-2 flex flex-wrap items-center gap-1">
				<span class="chip {TYPE[task.type].chip}">{TYPE[task.type].label}</span>
				{#if !isClosed(task)}
					{#if task.priority !== 'Medium'}
						<span class="chip {PRIORITY[task.priority]}">{task.priority}</span>
					{/if}
					{#if task.dueOn}
						<span class="chip tabular-nums {dueChipStyle(task.dueOn)}">
							{dueText(task.dueOn, now)}
						</span>
					{/if}
					{#if hasDraft(task)}
						<span class="chip {DRAFT_CHIP}">Draft ready</span>
					{/if}
					{#if task.assignee !== ME}
						<span class="chip {AGENT_CHIP}">{assigneeName(task.assignee)}</span>
					{/if}
				{/if}
				{#if columnKey === 'later' && task.snoozedUntil}
					<span class="chip bg-slate-500/10 text-slate-600 dark:text-slate-300">
						Back {wakeText(task.snoozedUntil)}
					</span>
				{/if}
			</span>
		</button>
	</li>
{/snippet}

{#snippet allClearEmblem()}
	<div
		class="mx-auto flex size-10 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 ring-inset dark:bg-emerald-500/15 dark:text-emerald-400"
		aria-hidden="true"
	>
		<svg
			viewBox="0 0 24 24"
			class="size-5 fill-none stroke-current stroke-[1.8]"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M20 7 9.5 17.5 4 12" />
		</svg>
	</div>
{/snippet}

{#if filtering && shown.length === 0}
	<main class="flex min-h-0 flex-1 items-center justify-center p-6">
		<div class="max-w-xs space-y-2.5 text-center">
			<div
				aria-hidden="true"
				class="mx-auto flex size-10 items-center justify-center rounded-xl bg-slate-500/10 text-slate-500 dark:text-slate-400"
			>
				<svg
					viewBox="0 0 24 24"
					class="size-5 fill-none stroke-current stroke-[1.8]"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<circle cx="11" cy="11" r="7" />
					<path d="M20 20l-3.5-3.5" />
				</svg>
			</div>
			<p class="text-sm font-semibold">No tasks match these filters</p>
			<p class="text-xs muted">
				Try loosening a filter, or clear everything to see the full board.
			</p>
			<button type="button" class="mt-1 btn" onclick={clearFilters}>Clear filters</button>
		</div>
	</main>
{:else if view === 'board'}
	<!--
		Phones swipe between columns; wide screens give full space to active columns (To do, Doing,
		Later) and fold Done / Won't do into sleek expandable drop rails on the right.
	-->
	<main class="relative flex min-h-0 flex-1 snap-x snap-mandatory gap-2.5 overflow-x-auto p-3">
		{#each ACTIVE_COLUMNS as [key, label, dot] (key)}
			{@const items = byColumn[key]}
			{@const over = dropOver === key}
			<section
				aria-label={label}
				class={[
					'flex w-[84vw] max-w-80 shrink-0 snap-center flex-col rounded-[20px] border border-hairline bg-slate-200/45 p-2 transition-[border-color,background-color,box-shadow] duration-150 lg:w-auto lg:max-w-none lg:min-w-0 lg:flex-1 lg:shrink dark:bg-slate-900/50',
					over && '!border-blue-500 bg-blue-500/10 ring-2 ring-blue-500/25'
				]}
				ondragover={(e) => {
					e.preventDefault();
					dropOver = key;
				}}
				ondragleave={() => dropOver === key && (dropOver = null)}
				ondrop={(e) => drop(e, key)}
			>
				<h2 class="flex items-center gap-2 px-1.5 py-1">
					<span aria-hidden="true" class="size-2 shrink-0 rounded-full {dot}"></span>
					<span class="eyebrow">{label}</span>
					{#if items.length > 0}
						<span
							class="ml-auto rounded-md bg-white/80 px-1.5 py-px text-[11px] font-bold text-slate-600 tabular-nums dark:bg-slate-800 dark:text-slate-300"
						>
							{items.length}
						</span>
					{/if}
				</h2>
				<ul class="relative mt-1 min-h-0 flex-1 space-y-2 overflow-y-auto px-0.5 pb-1">
					{#if over && dragging}
						<li
							class="anim-popover rounded-lg border border-dashed border-blue-500/70 bg-blue-500/8 px-3 py-2 text-center text-xs font-semibold text-blue-700 dark:text-blue-300"
						>
							{DROP_HINTS[key]}
						</li>
					{/if}
					{#each items as task (task.id)}
						{@render taskCard(task, key)}
					{:else}
						{#if !over}
							{#if key === 'todo' && allClear}
								<li class="rounded-xl border border-hairline surface-panel px-4 py-7 text-center">
									{@render allClearEmblem()}
									<p class="mt-2.5 text-sm font-bold tracking-tight">Your plate is clear</p>
									<p class="mt-1 text-xs leading-relaxed muted">
										Nothing waiting on you right now.
										{#if byColumn.later.length}
											{byColumn.later.length} tucked away in Later.
										{/if}
									</p>
									<button type="button" class="mt-3 btn !min-h-7" onclick={() => (adding = true)}>
										+ New task
									</button>
								</li>
							{:else}
								<li
									class="rounded-lg border border-dashed border-slate-300/80 px-3 py-6 text-center text-xs muted dark:border-slate-800"
								>
									{key === 'todo'
										? 'All clear here.'
										: key === 'doing'
											? 'Drag a task here while working on it.'
											: 'Snoozed tasks wait calmly here.'}
								</li>
							{/if}
						{/if}
					{/each}
				</ul>
			</section>
		{/each}

		<!-- Closed columns: full snap columns on phones, sleek collapsible drop rails on desktop -->
		{#each CLOSED_COLUMNS as [key, label, dot] (key)}
			{@const closedKey = key as 'done' | 'wont-do'}
			{@const items = byColumn[key]}
			{@const expanded = expandedClosed[closedKey]}
			{@const over = dropOver === key}
			{@const isDoneRail = key === 'done'}
			<section
				aria-label={label}
				class={[
					'flex shrink-0 snap-center flex-col rounded-[20px] border border-hairline bg-slate-200/35 p-2 transition-[width,border-color,background-color,box-shadow] duration-200 dark:bg-slate-900/35',
					expanded
						? 'w-[84vw] max-w-80 lg:w-64'
						: 'w-[84vw] max-w-80 lg:w-14 lg:items-center lg:px-1.5',
					over &&
						(isDoneRail
							? '!border-emerald-500 bg-emerald-500/12 ring-2 ring-emerald-500/30'
							: '!border-blue-500 bg-blue-500/10 ring-2 ring-blue-500/30'),
					dragging && !over && !expanded && 'border-dashed'
				]}
				ondragover={(e) => {
					e.preventDefault();
					dropOver = key;
				}}
				ondragleave={() => dropOver === key && (dropOver = null)}
				ondrop={(e) => drop(e, key)}
			>
				<!-- Collapsed desktop vertical rail trigger -->
				{#if !expanded}
					<button
						type="button"
						class={[
							'hidden h-full w-full cursor-pointer flex-col items-center gap-2.5 rounded-lg py-2 text-slate-500 transition-colors hover:bg-slate-300/40 hover:text-slate-900 lg:flex dark:text-slate-400 dark:hover:bg-slate-800/70 dark:hover:text-white',
							over && isDoneRail && 'text-emerald-700 dark:text-emerald-300'
						]}
						aria-expanded="false"
						title="Expand {label} ({items.length}) — or drop a task here"
						onclick={() => (expandedClosed[closedKey] = true)}
					>
						{#if isDoneRail && donePulse > 0}
							{#key donePulse}
								<span
									aria-hidden="true"
									class="anim-rail-pulse flex size-5 items-center justify-center rounded-full bg-emerald-500 text-white"
								>
									<svg
										viewBox="0 0 16 16"
										class="size-3 fill-none stroke-current stroke-[2.4]"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
									</svg>
								</span>
							{/key}
						{:else}
							<span aria-hidden="true" class="size-2 rounded-full {dot}"></span>
						{/if}
						{#if items.length > 0 || dragging}
							<span
								class={[
									'rounded-md px-1.5 py-px text-[11px] font-bold tabular-nums',
									over && isDoneRail
										? 'bg-emerald-500 text-white'
										: 'bg-white/80 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
								]}
							>
								{over && isDoneRail ? '✓' : items.length}
							</span>
						{/if}
						<span class="text-[11px] font-bold tracking-normal [writing-mode:vertical-rl]">
							{isDoneRail ? 'Done' : 'Won’t do'}
						</span>
					</button>
				{/if}

				<!-- Always visible on phones; mounted on desktop only when expanded -->
				{#if expanded || !isDesktop}
					<div class={['flex min-h-0 flex-1 flex-col', !expanded && 'lg:hidden']}>
						<div class="flex items-center gap-2 px-1.5 py-1">
							<span aria-hidden="true" class="size-2 shrink-0 rounded-full {dot}"></span>
							<h2 class="eyebrow">{label}</h2>
							{#if items.length > 0}
								<span
									class="ml-auto rounded-md bg-white/80 px-1.5 py-px text-[11px] font-bold text-slate-600 tabular-nums dark:bg-slate-800 dark:text-slate-300"
								>
									{items.length}
								</span>
							{/if}
							<button
								type="button"
								class={[
									'btn-quiet hidden !min-h-6 !px-1.5 lg:inline-flex',
									!items.length && 'ml-auto'
								]}
								title="Collapse {label}"
								aria-label="Collapse {label}"
								onclick={() => (expandedClosed[closedKey] = false)}
							>
								<svg
									aria-hidden="true"
									viewBox="0 0 16 16"
									class="size-3.5 fill-none stroke-current stroke-2"
									stroke-linecap="round"
									stroke-linejoin="round"
								>
									<path d="M10 4 6 8l4 4" />
								</svg>
							</button>
						</div>
						<ul class="relative mt-1 min-h-0 flex-1 space-y-2 overflow-y-auto px-0.5 pb-1">
							{#if over && dragging}
								<li
									class={[
										'anim-popover rounded-lg border border-dashed px-3 py-2 text-center text-xs font-semibold',
										isDoneRail
											? 'border-emerald-500/70 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
											: 'border-blue-500/70 bg-blue-500/8 text-blue-700 dark:text-blue-300'
									]}
								>
									{DROP_HINTS[key]}
								</li>
							{/if}
							{#each items as task (task.id)}
								{@render taskCard(task, key)}
							{:else}
								{#if !over}
									<li class="px-2 py-4 text-center text-xs muted">Nothing here yet.</li>
								{/if}
							{/each}
						</ul>
					</div>
				{/if}
			</section>
		{/each}
	</main>
{:else}
	<!-- Calm Focus List view: scannable prioritized sections -->
	<main class="min-h-0 flex-1 overflow-y-auto p-4">
		<div class="mx-auto max-w-3xl space-y-5">
			{#if allClear}
				<div class="card px-6 py-8 text-center">
					{@render allClearEmblem()}
					<p class="mt-3 text-base font-extrabold tracking-tight">Your plate is clear</p>
					<p class="mt-1 text-xs muted">
						Nothing waiting in To do or Doing right now.
						{#if byColumn.later.length}
							{byColumn.later.length} tucked away in Later.
						{/if}
					</p>
					<button type="button" class="mt-4 btn-primary" onclick={() => (adding = true)}>
						+ New task
					</button>
				</div>
			{/if}

			{#each ACTIVE_COLUMNS as [key, label, dot] (key)}
				{@const items = byColumn[key]}
				{#if !allClear || items.length > 0}
					<section aria-label={label}>
						<div class="mb-2 flex items-center gap-2 px-1">
							<span aria-hidden="true" class="size-2 rounded-full {dot}"></span>
							<h2 class="eyebrow">{label}</h2>
							{#if items.length > 0}
								<span class="text-xs font-semibold muted tabular-nums">{items.length}</span>
							{/if}
						</div>
						{#if items.length}
							<ul
								class="divide-y divide-slate-200/70 overflow-hidden card dark:divide-slate-800/80"
							>
								{#each items as task (task.id)}
									{@const who = task.personId ? person(task.personId) : undefined}
									{@const isSettled = settled?.id === task.id}
									<li>
										<button
											type="button"
											data-task-card={task.id}
											aria-haspopup="dialog"
											class={[
												'flex w-full cursor-pointer flex-col items-stretch gap-1.5 border-l-[3px] px-3.5 py-2.5 text-left transition-colors hover:bg-slate-50 sm:flex-row sm:items-center sm:gap-3 dark:hover:bg-slate-800/50',
												TYPE[task.type].bar,
												open === task.id && 'bg-blue-500/8',
												focusedId === task.id && open !== task.id && 'bg-blue-500/5',
												isSettled && 'anim-card-settle-accent'
											]}
											onclick={() => {
												focusedId = task.id;
												open = task.id;
											}}
										>
											<div class="flex min-w-0 flex-1 items-start gap-2">
												<div class="min-w-0 flex-1">
													<p class="text-sm font-semibold break-words sm:truncate">{task.title}</p>
													{#if task.reason}
														<p
															class="mt-0.5 line-clamp-2 text-xs text-slate-600 sm:line-clamp-1 dark:text-slate-300"
														>
															{task.reason}
														</p>
													{/if}
												</div>
												{#if who}
													<span class="shrink-0 sm:hidden">
														<Avatar name={displayName(who)} size="sm" />
													</span>
												{/if}
											</div>
											<div class="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
												<span class="chip {TYPE[task.type].chip}">{TYPE[task.type].label}</span>
												{#if task.priority !== 'Medium'}
													<span class="chip {PRIORITY[task.priority]}">{task.priority}</span>
												{/if}
												{#if task.dueOn}
													<span class="chip tabular-nums {dueChipStyle(task.dueOn)}">
														{dueText(task.dueOn, now)}
													</span>
												{/if}
												{#if key === 'later' && task.snoozedUntil}
													<span class="chip bg-slate-500/10 muted">
														Back {wakeText(task.snoozedUntil)}
													</span>
												{/if}
												{#if hasDraft(task)}
													<span class="chip {DRAFT_CHIP}">Draft</span>
												{/if}
												{#if task.assignee !== ME}
													<span class="chip {AGENT_CHIP}">{assigneeName(task.assignee)}</span>
												{/if}
												{#if who}
													<span class="hidden sm:inline-flex">
														<Avatar name={displayName(who)} size="sm" />
													</span>
												{/if}
											</div>
										</button>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="px-1 text-xs muted">Nothing here.</p>
						{/if}
					</section>
				{/if}
			{/each}

			<section>
				{#if byColumn.done.length || byColumn['wont-do'].length}
					<button
						type="button"
						class="btn-quiet"
						aria-expanded={showClosedList}
						onclick={() => (showClosedList = !showClosedList)}
					>
						{showClosedList
							? 'Hide completed'
							: `Show completed (${byColumn.done.length + byColumn['wont-do'].length})`}
					</button>
					{#if showClosedList}
						<ul
							class="mt-2 divide-y divide-slate-200/70 overflow-hidden card opacity-75 dark:divide-slate-800/80"
						>
							{#each [...byColumn.done, ...byColumn['wont-do']] as task (task.id)}
								<li>
									<button
										type="button"
										class="flex w-full cursor-pointer items-center gap-3 px-3.5 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-slate-800/50"
										onclick={() => (open = task.id)}
									>
										<span
											class={[
												'min-w-0 flex-1 truncate font-medium',
												task.status === 'wont-do' && 'line-through'
											]}
										>
											{task.title}
										</span>
										<span class="chip bg-slate-500/10 muted">
											{task.status === 'done' ? 'Done' : 'Won’t do'}
										</span>
									</button>
								</li>
							{/each}
						</ul>
					{/if}
				{:else}
					<p class="px-1 text-xs muted">Nothing here.</p>
				{/if}
			</section>
		</div>
	</main>
{/if}

<NewTaskDialog
	bind:open={adding}
	oncreated={(id) => {
		if (showArchived) showArchived = false;
		markSettled(id, 'accent');
	}}
/>

{#if open}
	{#key open}
		<TaskPanel taskId={open} onclose={() => (open = null)} oncompleted={pulseDone} />
	{/key}
{/if}

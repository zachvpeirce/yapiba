<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import { displayName } from '#lib/contact.ts';
	import {
		NO_FILTER,
		type InboxFilter,
		type InboxPage,
		type InboxRow,
		type Mark
	} from '#lib/inbox.ts';
	import { askInbox, fresh } from '#lib/messages.svelte.ts';
	import { ago, dueText } from '#lib/rules.ts';
	import StatusMark, { type Status } from '#lib/StatusMark.svelte';
	import TidyOld from '#lib/TidyOld.svelte';
	import { buildInboxTaskSignals } from '#lib/taskSignals.ts';
	import { taskTouched } from '#lib/taskTouch.svelte.ts';
	import {
		data,
		hasDraft,
		isUnanswered,
		isUnread,
		markChats,
		person,
		seen,
		writtenIn
	} from '#lib/store.svelte.ts';
	import { TYPE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';

	let { onquickjump }: { onquickjump?: () => void } = $props();

	let filter = $state<InboxFilter>({ ...NO_FILTER });
	let showMoreFilters = $state(false);
	let filterAnchor = $state<HTMLElement>();
	let listScroller = $state<HTMLElement>();
	let searchInput = $state<HTMLInputElement>();
	let focusedId = $state<string | null>(null);
	const now = $derived(clock.now);

	const secondaryToggles = [
		['scheduled', 'Scheduled'],
		['drafted', 'Draft'],
		['suggested', 'Suggested']
	] as const;
	const marks: Status[] = ['unread', 'unanswered', 'scheduled', 'drafted', 'suggested'];

	const kinds = [
		['all', 'All'],
		['direct', 'Direct'],
		['group', 'Groups']
	] as const;

	const filtering = $derived(JSON.stringify(filter) !== JSON.stringify(NO_FILTER));
	const calm = $derived(page.data.general?.calmCounts ?? true);
	const secondaryCount = $derived(
		(filter.kind !== 'all' ? 1 : 0) +
			(filter.channel !== 'all' ? 1 : 0) +
			(filter.scheduled ? 1 : 0) +
			(filter.drafted ? 1 : 0) +
			(filter.suggested ? 1 : 0)
	);
	const suggestedSet = $derived(new Set(data.drafts.map((d) => d.conversationId)));
	const suggested = $derived([...suggestedSet]);
	const taskSignals = $derived(buildInboxTaskSignals(data.tasks, data.people, now, taskTouched));
	const open = $derived(
		page.url.pathname.startsWith(`${resolve('/')}group/`)
			? page.params.id
			: (page.url.searchParams.get('chat') ??
					(page.params.id && !person(page.params.id) ? page.params.id : undefined))
	);

	let shown = $state.raw<InboxPage>();
	let failed = $state(false);
	let loadingMore = $state(false);
	let asking = 0;

	/**
	 * Keep a conversation pinned in a filtered list only while reading a thread you opened from
	 * that filter (so opening an unread chat doesn't yank it away mid-read). Changing any filter
	 * clears the pin, drops non-matching rows, and clears the active pane if it no longer matches.
	 */
	let pinnedOpen = $state<string | undefined>(undefined);
	let lastOpen = untrack(() => open);
	$effect(() => {
		const current = open;
		if (current !== lastOpen) {
			lastOpen = current;
			pinnedOpen = current;
		}
	});

	function matchesClientFilter(c: InboxRow['conversation']) {
		if (pinnedOpen && c.id === pinnedOpen) return true;
		if (filter.unread && !isUnread(c)) return false;
		if (filter.unanswered && !isUnanswered(c)) return false;
		return true;
	}

	function question(includePinned = true) {
		const { kind, channel, unread, unanswered, scheduled, search, drafted } = filter;
		let only: string[] | undefined = drafted ? writtenIn() : undefined;
		if (filter.suggested) only = only?.filter((id) => suggested.includes(id)) ?? suggested;
		return {
			kind,
			channel,
			unread,
			unanswered,
			scheduled,
			search,
			only,
			open: includePinned ? pinnedOpen : undefined
		};
	}

	function activeMatches(visible: InboxRow[]) {
		const currentOpen = untrack(() => open);
		if (currentOpen) return visible.some((r) => r.conversation.id === currentOpen);
		const personId = untrack(() => page.params.id);
		if (!personId) return false;
		return visible.some(
			(r) => r.conversation.kind === 'direct' && r.conversation.participantIds.includes(personId)
		);
	}

	async function load(limit = 50, again = false, fromFilterChange = false) {
		const mine = ++asking;
		let got: InboxPage;
		try {
			got = await askInbox({ ...untrack(() => question(!fromFilterChange)), limit });
		} catch {
			if (mine === asking) failed = true;
			return;
		}
		if (mine !== asking) return;
		seen(got.rows.map((r) => r.conversation));
		shown = got;
		failed = false;

		if (fromFilterChange && untrack(() => filtering)) {
			const atDetail = untrack(() => page.url.pathname !== resolve('/messages'));
			if (atDetail) {
				const visible = got.rows.filter((r) => matchesClientFilter(r.conversation));
				if (activeMatches(visible)) {
					pinnedOpen = untrack(() => open);
				} else {
					await goto(resolve('/messages'), { replaceState: true, reset: false });
				}
			}
		}
	}

	async function more() {
		const last = shown?.rows.at(-1);
		if (!shown?.more || !last || loadingMore) return;
		loadingMore = true;
		const mine = asking;
		try {
			const got = await askInbox({
				...question(),
				before: { at: last.conversation.lastAt!, id: last.conversation.id, rank: last.rank }
			});
			if (mine !== asking) return;
			seen(got.rows.map((r) => r.conversation));
			const have = new Set(shown.rows.map((r) => r.conversation.id));
			shown = {
				...got,
				rows: [...shown.rows, ...got.rows.filter((r) => !have.has(r.conversation.id))]
			};
		} catch {
			failed = true;
		} finally {
			loadingMore = false;
		}
	}

	let first = true;
	$effect(() => {
		JSON.stringify(filter);
		const isFirst = first;
		const wait = isFirst || !untrack(() => filter.search) ? 0 : 250;
		first = false;
		if (!isFirst) pinnedOpen = undefined;
		const timer = setTimeout(() => load(50, false, !isFirst), wait);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		if (!fresh.tick) return;
		untrack(() => {
			if (!shown || loadingMore) return;
			const nearTop = !listScroller || listScroller.scrollTop < 200;
			const cap = nearTop ? 100 : 250;
			load(Math.min(Math.max(shown.rows.length, 50), cap), true);
		});
	});

	function atEnd(node: HTMLElement) {
		const watcher = new IntersectionObserver(([entry]) => entry.isIntersecting && more());
		watcher.observe(node);
		return () => watcher.disconnect();
	}

	function latest(row: InboxRow) {
		const sent = data.sent.findLast((m) => m.conversationId === row.conversation.id);
		return sent ? { ...row, message: sent, dateOnly: false } : row;
	}

	const rows = $derived(
		(shown?.rows ?? [])
			.filter((raw) => matchesClientFilter(raw.conversation))
			.map((raw) => {
				const row = latest(raw);
				const c = row.conversation;
				const who = c.kind === 'direct' ? person(c.participantIds[0]) : undefined;
				const taskSignal = who ? taskSignals.get(who.id) : undefined;
				return {
					...row,
					who,
					taskSignal,
					title: who ? displayName(who) : (c.title ?? 'Group'),
					unread: isUnread(c),
					unanswered: isUnanswered(c),
					scheduled: !!c.scheduled,
					drafted: hasDraft(c.id),
					suggested: suggestedSet.has(c.id)
				};
			})
	);

	// Bulk selection mode
	let selecting = $state(false);
	let picked = $state<string[]>([]);
	let notSaved = $state(false);
	const chosen = $derived(rows.filter((r) => picked.includes(r.conversation.id)));
	const actions: [Mark, string][] = [
		['read', 'Read'],
		['unread', 'Unread'],
		['noReply', 'No reply needed'],
		['needsReply', 'Needs reply']
	];

	function stopSelecting() {
		selecting = false;
		picked = [];
	}

	function toggle(id: string) {
		picked = picked.includes(id) ? picked.filter((p) => p !== id) : [...picked, id];
	}

	function apply(action: Mark) {
		notSaved = false;
		const chats = chosen.slice(0, 1000).map((r) => r.conversation);
		markChats(action, chats).catch(() => (notSaved = true));
		stopSelecting();
	}

	// Single-row hover (desktop) & swipe (phone) triage, always backed by Undo.
	let swipedId = $state<string | null>(null);
	let touchStart: { id: string; x: number; y: number } | null = null;

	function quickMark(action: Mark, conversation: InboxRow['conversation'], event?: MouseEvent) {
		event?.preventDefault();
		event?.stopPropagation();
		notSaved = false;
		swipedId = null;
		markChats(action, [conversation]).catch(() => (notSaved = true));
	}

	function onTouchStart(id: string, event: TouchEvent) {
		if (selecting || event.touches.length !== 1) return;
		const t = event.touches[0];
		touchStart = { id, x: t.clientX, y: t.clientY };
	}

	function onTouchEnd(id: string, event: TouchEvent) {
		if (!touchStart || touchStart.id !== id || selecting) {
			touchStart = null;
			return;
		}
		const t = event.changedTouches[0];
		const dx = t.clientX - touchStart.x;
		const dy = t.clientY - touchStart.y;
		touchStart = null;
		if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
		if (dx < 0) swipedId = id;
		else if (swipedId === id) swipedId = null;
	}

	const sender = (message: InboxRow['message']) => {
		if (message.senderId === 'me') return 'You';
		return person(message.senderId)?.name.given ?? message.senderName;
	};
	const href = (row: (typeof rows)[number]) => {
		const { id, kind } = row.conversation;
		if (kind === 'group') return resolve('/group/[id]', { id });
		if (!row.who) return resolve('/thread/[id]', { id });
		return `${resolve('/thread/[id]', { id: row.who.id })}?chat=${encodeURIComponent(id)}`;
	};

	const quickMode = $derived(
		!filter.unread && !filter.unanswered
			? 'all'
			: filter.unread && !filter.unanswered
				? 'unread'
				: !filter.unread && filter.unanswered
					? 'unanswered'
					: 'both'
	);

	function setQuickMode(mode: 'all' | 'unread' | 'unanswered') {
		if (mode === 'all') {
			filter.unread = false;
			filter.unanswered = false;
		} else if (mode === 'unread') {
			filter.unread = !filter.unread;
		} else {
			filter.unanswered = !filter.unanswered;
		}
	}
	const isRootMessages = $derived(page.url.pathname === resolve('/messages'));

	function onInboxKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			if (showMoreFilters) showMoreFilters = false;
			if (selecting) stopSelecting();
			if (swipedId) swipedId = null;
			if (focusedId) focusedId = null;
			return;
		}
		if (e.metaKey || e.ctrlKey || e.altKey || selecting) return;
		const el = e.target as HTMLElement | null;
		const tag = el?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
		if (document.querySelector('dialog[open]')) return;

		if (e.key === '/') {
			e.preventDefault();
			searchInput?.focus();
			searchInput?.select();
			return;
		}
		if ((e.key === 'j' || e.key === 'k') && rows.length) {
			e.preventDefault();
			const currentId = focusedId ?? open ?? null;
			const idx = rows.findIndex((r) => r.conversation.id === currentId);
			const nextIdx =
				e.key === 'j' ? (idx < 0 ? 0 : Math.min(rows.length - 1, idx + 1)) : idx <= 0 ? 0 : idx - 1;
			const target = rows[nextIdx];
			focusedId = target.conversation.id;
			const rowEl = document.querySelector<HTMLElement>(
				`[data-inbox-row="${CSS.escape(target.conversation.id)}"]`
			);
			rowEl?.scrollIntoView({ block: 'nearest' });
			rowEl?.querySelector<HTMLElement>('[data-inbox-link]')?.focus({ preventScroll: true });
			return;
		}
		if (e.key === 'Enter' && focusedId) {
			const target = e.target as HTMLElement | null;
			if (target?.closest('[data-inbox-row]')) return;
			const row = rows.find((r) => r.conversation.id === focusedId);
			if (row) {
				e.preventDefault();
				goto(href(row));
			}
		}
	}
</script>

<svelte:window
	onkeydown={onInboxKeydown}
	onpointerdown={(e) => {
		if (showMoreFilters && !filterAnchor?.contains(e.target as Node)) showMoreFilters = false;
	}}
/>

<!-- Sticky header so search and filters remain reachable while scrolling -->
<header
	bind:this={filterAnchor}
	class="relative shrink-0 border-b border-hairline surface-panel px-3 pt-3 pb-2.5"
>
	<div class="flex items-center justify-between gap-2">
		{#if isRootMessages}
			<h1 class="text-base font-extrabold tracking-tight">Messages</h1>
		{:else}
			<h2 class="text-base font-extrabold tracking-tight">Messages</h2>
		{/if}
		<div class="flex items-center gap-1">
			<!-- With calm counts, totals appear only when actively filtering or searching -->
			{#if !filtering && !calm && shown?.all}
				<span class="mr-1 text-[11px] font-semibold muted tabular-nums">{shown.all}</span>
			{/if}
			{#if filtering}
				{#if shown}
					<span class="mr-1 text-[11px] font-semibold muted tabular-nums">
						{shown.total} of {shown.all}
					</span>
				{/if}
				<button
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					onclick={() => (filter = { ...NO_FILTER })}
				>
					Clear
				</button>
			{/if}
			{#if onquickjump}
				<button
					type="button"
					class="btn-quiet !min-h-7 !px-2 lg:hidden pointer-coarse:!min-h-10"
					aria-label="Quick jump and capture"
					onclick={onquickjump}
				>
					+ Quick
				</button>
			{/if}
			{#if !selecting}
				<a
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					href={resolve('/messages/new')}
				>
					New message
				</a>
			{/if}
			{#if !selecting && rows.length}
				<button
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					onclick={() => (selecting = true)}
				>
					Select
				</button>
			{/if}
		</div>
	</div>

	<div class="relative mt-2">
		<input
			bind:this={searchInput}
			bind:value={filter.search}
			type="search"
			maxlength="200"
			aria-label="Search messages"
			placeholder="Search people and messages…"
			class="w-full field !py-1.5"
		/>
	</div>

	<!-- Primary compact filter row: 90% case on one clean line + progressive disclosure for rest -->
	<div class="mt-2 flex items-center gap-1" role="group" aria-label="Quick filters">
		<button
			type="button"
			class="toggle !min-h-7 flex-1 !px-2 text-[11px] pointer-coarse:!min-h-9"
			aria-pressed={quickMode === 'all'}
			onclick={() => setQuickMode('all')}
		>
			All
		</button>
		<button
			type="button"
			class="toggle !min-h-7 flex-1 !px-2 text-[11px] pointer-coarse:!min-h-9"
			aria-pressed={filter.unread}
			onclick={() => setQuickMode('unread')}
		>
			<StatusMark status="unread" decorative />
			Unread
		</button>
		<button
			type="button"
			class="toggle !min-h-7 flex-1 !px-2 text-[11px] pointer-coarse:!min-h-9"
			aria-pressed={filter.unanswered}
			onclick={() => setQuickMode('unanswered')}
		>
			<StatusMark status="unanswered" decorative />
			Unanswered
		</button>
		<button
			type="button"
			class="toggle !min-h-7 !px-2 text-[11px] pointer-coarse:!min-h-9"
			aria-pressed={showMoreFilters || secondaryCount > 0}
			aria-expanded={showMoreFilters}
			aria-label="More filters"
			title="More filters (channel, groups, scheduled, drafts)"
			onclick={() => (showMoreFilters = !showMoreFilters)}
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
			{#if secondaryCount > 0}
				<span class="tabular-nums">{secondaryCount}</span>
			{/if}
		</button>
	</div>

	{#if showMoreFilters}
		<div
			class="anim-popover absolute inset-x-3 top-full z-30 mt-1 space-y-2 card p-2.5 shadow-xl"
			role="region"
			aria-label="More filters"
		>
			<div class="flex gap-1.5">
				<div class="flex flex-1 gap-1" role="group" aria-label="Kind of chat">
					{#each kinds as [kind, label] (kind)}
						<button
							type="button"
							class="toggle min-h-7 flex-1 px-2 text-[11px] pointer-coarse:min-h-9"
							aria-pressed={filter.kind === kind}
							onclick={() => (filter.kind = kind)}
						>
							{label}
						</button>
					{/each}
				</div>
				<select bind:value={filter.channel} class="field !py-1 text-xs" aria-label="Channel">
					<option value="all">All channels</option>
					{#each shown?.channels ?? [] as c (c)}<option>{c}</option>{/each}
				</select>
			</div>
			<div class="flex gap-1" role="group" aria-label="Scheduled and draft filters">
				{#each secondaryToggles as [key, label] (key)}
					<button
						type="button"
						class="toggle min-h-7 flex-1 px-2 text-[11px] pointer-coarse:min-h-9"
						aria-pressed={filter[key]}
						onclick={() => (filter[key] = !filter[key])}
					>
						<StatusMark status={key} decorative />
						{label}
					</button>
				{/each}
			</div>
		</div>
	{/if}

	{#if shown?.trouble}
		<p class="mt-2 rounded-lg bg-amber-400/90 px-2.5 py-1.5 text-xs font-semibold text-slate-950">
			Messages are not updating. {shown.trouble}
		</p>
	{/if}
	{#if shown?.held}
		{@const held = shown.held}
		<a
			class="mt-2 flex items-center justify-between rounded-lg bg-amber-400/90 px-2.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
			href={held.kind === 'group'
				? resolve('/group/[id]', { id: held.conversationId })
				: held.personId
					? `${resolve('/thread/[id]', { id: held.personId })}?chat=${encodeURIComponent(held.conversationId)}`
					: resolve('/thread/[id]', { id: held.conversationId })}
		>
			<span>
				{held.count === 1 ? '1 scheduled message is' : `${held.count} scheduled messages are`} waiting
				for you
			</span>
			<span aria-hidden="true">›</span>
		</a>
	{/if}
	{#if notSaved}
		<p
			class="mt-2 flex items-center justify-between gap-2 text-xs font-semibold text-rose-600 dark:text-rose-400"
			role="status"
		>
			<span>Could not update the chat's status. Check your connection and try again.</span>
			<button
				type="button"
				class="btn-quiet min-h-7 px-1.5 pointer-coarse:min-h-10"
				onclick={() => (notSaved = false)}
			>
				Dismiss
			</button>
		</p>
	{/if}
	{#if failed}
		<p class="mt-2 flex items-center gap-2 text-xs" role="status">
			Could not load messages.
			<button class="btn !min-h-7 pointer-coarse:!min-h-10" onclick={() => load()}>
				Try again
			</button>
		</p>
	{/if}
</header>

{#if selecting}
	<div class="shrink-0 card-subtle !rounded-none border-b border-hairline px-3 py-2">
		<div class="flex items-center gap-1.5">
			<p class="mr-auto text-xs font-bold tabular-nums" role="status">
				{chosen.length} selected
			</p>
			{#if chosen.length}
				<button
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					onclick={() => (picked = [])}
				>
					Deselect
				</button>
			{:else}
				<button
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					onclick={() => (picked = rows.map((r) => r.conversation.id))}
				>
					All shown
				</button>
			{/if}
			<button class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10" onclick={stopSelecting}>
				Done
			</button>
		</div>
		<div class="mt-1.5 grid grid-cols-2 gap-1" role="group" aria-label="Mark selected">
			{#each actions as [action, label] (action)}
				<button
					class="btn !min-h-7 pointer-coarse:!min-h-10"
					disabled={!chosen.length}
					onclick={() => apply(action)}
				>
					{label}
				</button>
			{/each}
		</div>
		<TidyOld ondone={stopSelecting} />
	</div>
{/if}

<div bind:this={listScroller} class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
	<ul class="divide-y divide-slate-200/60 dark:divide-slate-800/70">
		{#each rows as row (row.conversation.id)}
			{@const current = open === row.conversation.id}
			{@const kbdFocus = !selecting && focusedId === row.conversation.id && !current}
			{@const ticked = picked.includes(row.conversation.id)}
			{@const swiped = !selecting && swipedId === row.conversation.id}
			{@const hasSignals =
				row.conversation.kind === 'group' ||
				(row.unanswered && row.conversation.soon) ||
				!!row.taskSignal}
			<li
				data-inbox-row={row.conversation.id}
				class="group relative overflow-hidden"
				ontouchstart={(e) => onTouchStart(row.conversation.id, e)}
				ontouchend={(e) => onTouchEnd(row.conversation.id, e)}
			>
				<!-- Mobile swipe-left reveal actions (< lg) -->
				{#if !selecting}
					<div
						class={[
							'absolute inset-y-0 right-0 flex w-36 items-stretch lg:hidden',
							!swiped && 'pointer-events-none invisible'
						]}
						aria-hidden={!swiped}
					>
						<button
							type="button"
							class="flex flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 bg-emerald-600 px-1 text-[11px] font-bold text-white active:bg-emerald-700"
							onclick={(e) =>
								quickMark(row.unanswered ? 'noReply' : 'needsReply', row.conversation, e)}
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								class="size-3.5 shrink-0 fill-none stroke-current stroke-2"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								{#if row.unanswered}
									<path d="M5 13l4 4L19 7" />
								{:else}
									<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v3" />
								{/if}
							</svg>
							<span>{row.unanswered ? 'No reply' : 'Reply'}</span>
						</button>
						<button
							type="button"
							class="flex flex-1 cursor-pointer flex-col items-center justify-center gap-1 bg-blue-600 px-1 text-[11px] font-bold text-white active:bg-blue-700"
							onclick={(e) => quickMark(row.unread ? 'read' : 'unread', row.conversation, e)}
						>
							<span
								aria-hidden="true"
								class={[
									'size-2.5 rounded-full',
									row.unread ? 'border-2 border-current' : 'bg-current'
								]}
							></span>
							<span>{row.unread ? 'Read' : 'Unread'}</span>
						</button>
					</div>
				{/if}

				<svelte:element
					this={selecting ? 'button' : 'a'}
					data-inbox-link
					type={selecting ? 'button' : undefined}
					href={selecting ? undefined : href(row)}
					role={selecting ? 'checkbox' : undefined}
					aria-checked={selecting ? ticked : undefined}
					aria-current={!selecting && current ? 'page' : undefined}
					onclick={selecting
						? () => toggle(row.conversation.id)
						: swiped
							? (e: MouseEvent) => {
									e.preventDefault();
									swipedId = null;
								}
							: () => (focusedId = row.conversation.id)}
					class={[
						'relative flex w-full cursor-pointer items-start gap-2.5 border-l-[3px] surface-panel px-3 py-2.5 text-left transition-[transform,background-color,border-color] duration-150 ease-out',
						swiped && '-translate-x-36 lg:translate-x-0',
						(selecting ? ticked : current)
							? 'border-l-blue-600 !bg-blue-500/8 dark:!bg-blue-500/12'
							: kbdFocus
								? 'border-l-blue-400/70 !bg-blue-500/5 dark:!bg-blue-500/8'
								: 'border-l-transparent hover:!bg-slate-100/80 dark:hover:!bg-slate-800/45'
					]}
				>
					{#if selecting}
						<span
							aria-hidden="true"
							class={[
								'mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border-2 text-xs font-black transition-colors',
								ticked
									? 'border-blue-600 bg-blue-600 text-white'
									: 'border-slate-300 dark:border-slate-600'
							]}
						>
							{ticked ? '✓' : ''}
						</span>
					{:else}
						<Avatar name={row.title} />
					{/if}
					<span class="min-w-0 flex-1">
						<!-- Line 1: Name + time + subtle status mark -->
						<span class="flex items-center gap-1.5">
							<span
								class={[
									'min-w-0 flex-1 truncate text-[13px]',
									row.unread ? 'font-bold text-slate-950 dark:text-white' : 'font-semibold'
								]}
							>
								{row.title}
							</span>
							{#if row.who?.archivedAt}
								<span class="chip shrink-0 bg-slate-500/10 muted">Archived</span>
							{/if}
							<span
								class={[
									'flex shrink-0 items-center gap-1.5 transition-opacity duration-150',
									!selecting && 'lg:group-focus-within:opacity-0 lg:group-hover:opacity-0'
								]}
							>
								{#each marks as mark (mark)}
									{#if row[mark] && !(mark === 'suggested' && row.drafted)}
										<StatusMark status={mark} />
									{/if}
								{/each}
								<span class="text-[11px] muted tabular-nums">{ago(row.message.at, now)}</span>
							</span>
						</span>

						<!-- Line 2: Inline channel icon + concise preview -->
						<span class="mt-0.5 flex items-center gap-1.5">
							<span class="shrink-0">
								<ChannelIcon channel={row.conversation.channel} bare tinted />
							</span>
							<span
								class={[
									'min-w-0 flex-1 truncate text-xs',
									row.unread ? 'font-medium text-slate-800 dark:text-slate-200' : 'muted'
								]}
							>
								{#if row.dateOnly}
									<span class="italic">Older history not loaded</span>
								{:else}
									{#if row.message.senderId === 'me' || row.conversation.kind === 'group'}
										<span class="font-medium">{sender(row.message)}:</span>
									{/if}
									{#if row.message.deleted}
										<span class="italic">Message deleted</span>
									{:else}
										{row.message.text}
									{/if}
								{/if}
							</span>
						</span>

						<!-- Line 3: Progressive disclosure — ONLY when high-signal -->
						{#if hasSignals}
							<span class="mt-1.5 flex flex-wrap items-center gap-1">
								{#if row.conversation.kind === 'group'}
									<span class="chip bg-slate-500/10 text-slate-600 dark:text-slate-300">Group</span>
								{/if}
								{#if row.unanswered && row.conversation.soon}
									<span
										class="chip bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/25 ring-inset dark:text-amber-300"
									>
										{row.conversation.soon === 'now' ? 'Time-sensitive' : 'Reply today'}
									</span>
								{/if}
								{#if row.taskSignal}
									{@const sig = row.taskSignal}
									<span
										title={sig.task.title}
										class={[
											'chip max-w-full truncate',
											sig.kind === 'past-due' || sig.kind === 'due-today'
												? 'bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/25 ring-inset dark:text-amber-300'
												: 'bg-blue-500/10 text-blue-700 ring-1 ring-blue-500/20 ring-inset dark:text-blue-300'
										]}
									>
										<span
											aria-hidden="true"
											class="size-1.5 shrink-0 rounded-full {TYPE[sig.task.type].dot}"
										></span>
										<span class="truncate">
											{#if sig.task.dueOn && (sig.kind === 'past-due' || sig.kind === 'due-today')}
												{dueText(sig.task.dueOn, now)} · {sig.task.title}
											{:else if sig.kind === 'in-progress'}
												Doing · {sig.task.title}
											{:else if sig.kind === 'status-changed'}
												Updated · {sig.task.title}
											{:else}
												{sig.task.title}
											{/if}
										</span>
									</span>
								{/if}
							</span>
						{/if}
					</span>
				</svelte:element>

				<!-- Quiet desktop hover triage pill (1-tap with Undo, cleanly swaps with timestamp) -->
				{#if !selecting}
					<div
						class="pointer-events-none absolute top-2 right-2 z-10 hidden items-center gap-0.5 rounded-lg border border-hairline surface-panel p-0.5 opacity-0 shadow-sm transition-opacity duration-150 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 lg:flex"
					>
						<button
							type="button"
							class={[
								'inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors dark:text-slate-400',
								row.unanswered
									? 'hover:bg-emerald-500/12 hover:text-emerald-700 dark:hover:text-emerald-300'
									: 'hover:bg-amber-500/12 hover:text-amber-700 dark:hover:text-amber-300'
							]}
							aria-label={row.unanswered
								? `No reply needed for ${row.title}`
								: `Mark ${row.title} as needing a reply`}
							onclick={(e) =>
								quickMark(row.unanswered ? 'noReply' : 'needsReply', row.conversation, e)}
						>
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								class="size-3.5 shrink-0 fill-none stroke-current stroke-2"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								{#if row.unanswered}
									<path d="M5 13l4 4L19 7" />
								{:else}
									<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v3" />
								{/if}
							</svg>
						</button>
						<button
							type="button"
							class="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-blue-500/12 hover:text-blue-700 dark:text-slate-400 dark:hover:text-blue-300"
							aria-label={row.unread ? `Mark ${row.title} read` : `Mark ${row.title} unread`}
							onclick={(e) => quickMark(row.unread ? 'read' : 'unread', row.conversation, e)}
						>
							<span
								aria-hidden="true"
								class={[
									'size-2.5 rounded-full',
									row.unread ? 'border-2 border-current' : 'bg-blue-600 dark:bg-blue-400'
								]}
							></span>
						</button>
					</div>
					<!-- Mobile quick-triage cue so swipe-left actions are also discoverable by tap -->
					<button
						type="button"
						class="absolute right-2 bottom-2 z-10 inline-flex size-7 items-center justify-center rounded-md text-slate-400 transition-colors before:absolute before:-inset-1.5 before:content-[''] hover:bg-slate-200/70 hover:text-slate-700 lg:hidden dark:text-slate-500 dark:hover:bg-slate-800 dark:hover:text-slate-200"
						aria-label={swiped
							? `Close actions for ${row.title}`
							: `Quick actions for ${row.title}`}
						aria-expanded={swiped}
						onclick={(e) => {
							e.preventDefault();
							e.stopPropagation();
							swipedId = swiped ? null : row.conversation.id;
						}}
					>
						<span aria-hidden="true" class="text-sm leading-none">⋯</span>
					</button>
				{/if}
			</li>
		{:else}
			{#if !shown && !failed}
				<!-- Calm hairline skeleton rows while loading -->
				{#each [0, 1, 2, 3, 4, 5] as n (n)}
					<li
						aria-hidden="true"
						class="anim-skeleton flex items-start gap-2.5 px-3 py-3"
						style:animation-delay="{n * 80}ms"
					>
						<span class="size-9 shrink-0 rounded-full bg-slate-200/80 dark:bg-slate-800"></span>
						<span class="min-w-0 flex-1 space-y-2 pt-0.5">
							<span class="flex items-center justify-between gap-4">
								<span class="h-3 w-28 rounded bg-slate-200/80 dark:bg-slate-800"></span>
								<span class="h-2.5 w-8 rounded bg-slate-200/60 dark:bg-slate-800/70"></span>
							</span>
							<span class="block h-2.5 w-4/5 rounded bg-slate-200/60 dark:bg-slate-800/70"></span>
						</span>
					</li>
				{/each}
			{:else if shown}
				<li class="px-5 py-10 text-center">
					{#if shown.all && !filter.search && !secondaryCount && (filter.unread || filter.unanswered)}
						<div
							aria-hidden="true"
							class="mx-auto flex size-9 items-center justify-center rounded-xl bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 ring-inset dark:text-emerald-400"
						>
							<svg
								viewBox="0 0 24 24"
								class="size-4.5 fill-none stroke-current stroke-[2]"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<path d="M20 7 9.5 17.5 4 12" />
							</svg>
						</div>
						<p class="mt-2.5 text-xs font-bold">
							{filter.unread && filter.unanswered
								? 'All caught up'
								: filter.unread
									? 'Nothing unread'
									: 'Every chat answered'}
						</p>
						<p class="mt-1 text-xs muted">
							{filter.unread && !filter.unanswered
								? 'You have read everything waiting for you.'
								: 'Nothing waiting on a reply right now.'}
						</p>
						<button
							type="button"
							class="mt-3 btn !min-h-7 pointer-coarse:!min-h-10"
							onclick={() => (filter = { ...NO_FILTER })}
						>
							Show all
						</button>
					{:else if shown.all}
						<p class="text-xs font-semibold">No chats match these filters.</p>
						{#if filtering}
							<button
								type="button"
								class="mt-2.5 btn !min-h-7 pointer-coarse:!min-h-10"
								onclick={() => (filter = { ...NO_FILTER })}
							>
								Clear filters
							</button>
						{/if}
					{:else}
						<p class="text-xs muted">No chats yet.</p>
					{/if}
				</li>
			{:else}
				<li class="px-5 py-10 text-center">
					<p class="text-xs muted">The list could not be loaded.</p>
				</li>
			{/if}
		{/each}
		{#if shown?.more}
			{#key shown}
				<li class="p-3" {@attach atEnd}>
					<button class="btn w-full" disabled={loadingMore} onclick={more}>
						{loadingMore ? 'Loading…' : 'Show more'}
					</button>
				</li>
			{/key}
		{/if}
	</ul>

	{#if sync.sample}
		<footer class="py-3 text-center text-[11px] muted">Practice data. Nothing is sent.</footer>
	{/if}
</div>

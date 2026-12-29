<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SearchInput from '#lib/SearchInput.svelte';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import { displayName } from '#lib/contact.ts';
	import {
		inboxQuery,
		NO_FILTER,
		type InboxFilter,
		type InboxPage,
		type InboxRow,
		type Mark,
		type View,
		type Written
	} from '#lib/inbox.ts';
	import { askInbox, fresh } from '#lib/messages.svelte.ts';
	import { ago, dueState, dueText, whenText } from '#lib/rules.ts';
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
		unsentText,
		writtenIn
	} from '#lib/store.svelte.ts';
	import { DUE } from '#lib/style.ts';
	import { sync } from '#lib/sync.svelte.ts';

	let { onquickjump }: { onquickjump?: () => void } = $props();

	let filter = $state<InboxFilter>({ ...NO_FILTER });
	let showMoreFilters = $state(false);
	let showMenu = $state(false);
	let filterAnchor = $state<HTMLElement>();
	let menuAnchor = $state<HTMLElement>();
	let listScroller = $state<HTMLElement>();
	let searchInput = $state<HTMLInputElement>();
	let focusedId = $state<string | null>(null);
	const now = $derived(clock.now);

	const views = [
		['unread', 'Unread', 'unread'],
		['unanswered', 'Unanswered', 'unanswered'],
		['written', 'Drafted', 'drafted']
	] as const;
	const writtenKinds = [
		['drafted', 'Yours'],
		['scheduled', 'Scheduled'],
		['suggested', 'Suggested']
	] as const;
	const marks: Status[] = ['unread', 'unanswered', 'scheduled', 'drafted', 'suggested'];

	const kinds = [
		['direct', 'Direct'],
		['group', 'Groups']
	] as const;

	const filtering = $derived(JSON.stringify(filter) !== JSON.stringify(NO_FILTER));
	const calm = $derived(page.data.general?.calmCounts ?? true);
	const narrowedBy = $derived(filter.kind !== 'all' || filter.channel !== 'all');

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
		if (filter.view === 'unread') return isUnread(c);
		if (filter.view === 'unanswered') return isUnanswered(c);
		if (filter.view !== 'written') return true;
		const is = {
			drafted: hasDraft(c.id),
			scheduled: !!c.scheduled,
			suggested: suggestedSet.has(c.id)
		};
		return filter.written ? is[filter.written] : is.drafted || is.scheduled || is.suggested;
	}

	function question(includePinned = true) {
		return {
			...inboxQuery(filter, writtenIn(), suggested),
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

	/** In the Drafted view, the words that have yet to go, in place of the last message. */
	function waitingToGo({ conversation: { id }, scheduled }: InboxRow) {
		const only = filter.written;
		if ((!only || only === 'drafted') && hasDraft(id)) {
			return { label: 'Draft', text: unsentText(id) ?? 'A file' };
		}
		if ((!only || only === 'scheduled') && scheduled) {
			return {
				label: `Scheduled ${whenText(scheduled.at, now)}`,
				text: scheduled.text || 'A file'
			};
		}
		const suggestion = data.drafts.find((d) => d.conversationId === id);
		if ((!only || only === 'suggested') && suggestion) {
			return { label: 'Suggested', text: suggestion.text };
		}
		return undefined;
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
					suggested: suggestedSet.has(c.id),
					waiting: filter.view === 'written' && !filter.search ? waitingToGo(row) : undefined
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

	/** Tapping the one in use turns it off again: there is no separate "All". */
	function setView(view: View) {
		filter.view = filter.view === view ? '' : view;
		filter.written = '';
	}
	function setWritten(written: Written) {
		filter.written = filter.written === written ? '' : written;
	}
	const isRootMessages = $derived(page.url.pathname === resolve('/messages'));

	function onInboxKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			// With nothing else to close, Escape clears the filters, but only from the list itself.
			const from = e.target as Node;
			const inList =
				from === document.body || filterAnchor?.contains(from) || listScroller?.contains(from);
			const nothingOpen = !showMoreFilters && !showMenu && !selecting && !swipedId;
			if (nothingOpen && filtering && inList && !document.querySelector('dialog[open]')) {
				filter = { ...NO_FILTER };
			}
			if (showMoreFilters) showMoreFilters = false;
			if (showMenu) showMenu = false;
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
		const at = e.target as Node;
		if (showMoreFilters && !filterAnchor?.contains(at)) showMoreFilters = false;
		if (showMenu && !menuAnchor?.contains(at)) showMenu = false;
	}}
/>

<!-- Sticky header so search and filters remain reachable while scrolling -->
<header class="relative shrink-0 border-b border-hairline surface-panel px-3 pt-2 pb-2.5">
	<div class="flex items-center justify-between gap-2">
		<div class="flex items-baseline gap-2">
			{#if isRootMessages}
				<h1 class="text-base font-extrabold tracking-tight">Messages</h1>
			{:else}
				<h2 class="text-base font-extrabold tracking-tight">Messages</h2>
			{/if}
			<!-- With calm counts, totals appear only when actively filtering or searching -->
			{#if !filtering && !calm && shown?.all}
				<span class="text-[11px] font-semibold muted tabular-nums">{shown.all}</span>
			{/if}
		</div>
		<div class="-mr-1.5 flex items-center">
			<a
				class="btn-quiet !min-h-8 w-8 !px-0 pointer-coarse:!min-h-11 pointer-coarse:w-11"
				href={resolve('/messages/new')}
				aria-label="New message"
				title="New message"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					class="size-4.5 fill-none stroke-current stroke-2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path
						d="M12 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-6M17.500 3.500a2.100 2.100 0 0 1 3 3L12 15l-4 1 1-4z"
					/>
				</svg>
			</a>
			<div class="relative" bind:this={menuAnchor}>
				<button
					type="button"
					class="btn-quiet !min-h-8 w-8 !px-0 pointer-coarse:!min-h-11 pointer-coarse:w-11"
					aria-label="More actions"
					title="More actions"
					aria-expanded={showMenu}
					onclick={() => (showMenu = !showMenu)}
				>
					<svg aria-hidden="true" viewBox="0 0 24 24" class="size-4.5 fill-current">
						<circle cx="5" cy="12" r="1.7" />
						<circle cx="12" cy="12" r="1.7" />
						<circle cx="19" cy="12" r="1.7" />
					</svg>
				</button>
				{#if showMenu}
					<div class="anim-popover absolute top-full right-0 z-30 mt-1 w-44 card p-1 shadow-xl">
						<button
							type="button"
							class="btn-quiet w-full !justify-start disabled:opacity-40"
							disabled={selecting || !rows.length}
							onclick={() => {
								selecting = true;
								showMenu = false;
							}}
						>
							Select chats
						</button>
						{#if onquickjump}
							<button
								type="button"
								class="btn-quiet w-full !justify-start lg:hidden"
								onclick={() => {
									showMenu = false;
									onquickjump();
								}}
							>
								Quick add
							</button>
						{/if}
					</div>
				{/if}
			</div>
		</div>
	</div>

	<SearchInput
		bind:ref={searchInput}
		bind:value={filter.search}
		maxlength={200}
		aria-label="Search messages"
		placeholder="Search people and messages…"
		class="mt-1"
		inputClass="!py-1.5"
	/>

	<div bind:this={filterAnchor} class="relative mt-2">
		<div class="flex items-center gap-1">
			<div class="flex flex-1 gap-1" role="group" aria-label="Show only">
				{#each views as [view, label, mark] (view)}
					<button
						type="button"
						class="toggle !min-h-7 flex-auto !gap-1 !px-1.5 text-[11px] pointer-coarse:!min-h-9"
						aria-pressed={filter.view === view}
						onclick={() => setView(view)}
					>
						<StatusMark status={mark} decorative />
						{label}
						{#if filter.view === view}<span aria-hidden="true">×</span>{/if}
					</button>
				{/each}
			</div>
			<button
				type="button"
				class="toggle !min-h-7 !px-2 pointer-coarse:!min-h-9"
				aria-pressed={narrowedBy}
				aria-expanded={showMoreFilters}
				aria-label="Filter by chat or channel"
				title="Filter by chat or channel"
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
			</button>
		</div>

		{#if showMoreFilters}
			<div
				class="anim-popover absolute inset-x-0 top-full z-30 mt-1 space-y-1.5 card p-2.5 shadow-xl"
				role="region"
				aria-label="Filter by chat or channel"
			>
				<p class="eyebrow">Chats</p>
				<div class="flex gap-1" role="group" aria-label="Kind of chat">
					{#each kinds as [kind, label] (kind)}
						<button
							type="button"
							class="toggle min-h-8 flex-1 px-2 text-[11px] pointer-coarse:min-h-10"
							aria-pressed={filter.kind === kind}
							onclick={() => (filter.kind = filter.kind === kind ? 'all' : kind)}
						>
							{label}
						</button>
					{/each}
				</div>
				{#if shown?.channels.length}
					<p class="pt-1 eyebrow">Channel</p>
					<div
						class="grid max-h-64 grid-cols-4 gap-1 overflow-y-auto"
						role="group"
						aria-label="Channel"
					>
						{#each shown.channels.toSorted() as c (c)}
							<button
								type="button"
								class="toggle min-w-0 flex-col !gap-0.5 !px-0.5 py-1.5 text-[10px] [&_svg]:size-4.5"
								aria-pressed={filter.channel === c}
								title={c}
								onclick={() => {
									filter.channel = filter.channel === c ? 'all' : c;
									showMoreFilters = false;
								}}
							>
								<span aria-hidden="true">
									<ChannelIcon channel={c} bare tinted={filter.channel !== c} />
								</span>
								<span class="w-full truncate">{c.replace(/^Google /, 'G ')}</span>
							</button>
						{/each}
					</div>
				{/if}
			</div>
		{/if}
	</div>

	{#if filter.view === 'written'}
		<div
			class="mt-1.5 flex gap-1 card-subtle p-1"
			role="group"
			aria-label="Kind of drafted message"
		>
			{#each writtenKinds as [kind, label] (kind)}
				<button
					type="button"
					class="toggle !min-h-7 flex-auto !gap-1 !px-1.5 text-[11px] pointer-coarse:!min-h-9"
					aria-pressed={filter.written === kind}
					onclick={() => setWritten(kind)}
				>
					<StatusMark status={kind} decorative />
					{label}
					{#if filter.written === kind}<span aria-hidden="true">×</span>{/if}
				</button>
			{/each}
		</div>
	{/if}

	{#if filtering && shown}
		<div class="mt-2 flex flex-wrap items-center gap-1.5">
			<p class="text-[11px] font-semibold muted tabular-nums" role="status">
				{shown.total}
				{shown.total === 1 ? 'match' : 'matches'}
			</p>
			{#if filter.kind !== 'all'}
				<button
					type="button"
					class="pill-clause min-h-7 cursor-pointer"
					aria-label="Remove {filter.kind} filter"
					onclick={() => (filter.kind = 'all')}
				>
					{filter.kind === 'group' ? 'Groups' : 'Direct'} <span aria-hidden="true">×</span>
				</button>
			{/if}
			{#if filter.channel !== 'all'}
				<button
					type="button"
					class="pill-clause min-h-7 cursor-pointer"
					aria-label="Remove {filter.channel} filter"
					onclick={() => (filter.channel = 'all')}
				>
					{filter.channel} <span aria-hidden="true">×</span>
				</button>
			{/if}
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
								{#if row.waiting}
									<span class="text-teal-700 dark:text-teal-300">
										<span class="font-medium">{row.waiting.label}:</span>
										{row.waiting.text}
									</span>
								{:else if row.dateOnly}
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
										class={['chip max-w-full truncate', DUE[dueState(sig.task.dueOn, now)].chip]}
									>
										<span
											aria-hidden="true"
											class="size-1.5 shrink-0 rounded-full {DUE[dueState(sig.task.dueOn, now)]
												.dot}"
										></span>
										<span class="truncate">
											{#if sig.task.dueOn && (sig.kind === 'past-due' || sig.kind === 'due-today')}
												{dueText(sig.task.dueOn, now)} · {sig.task.title}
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

				<!-- Over the avatar, outside the link: tapping it starts selecting -->
				{#if !selecting && !swiped}
					<button
						type="button"
						class="absolute top-2.5 left-[15px] z-10 size-9 cursor-pointer rounded-lg hover:ring-2 hover:ring-blue-500"
						aria-label="Select {row.title}"
						onclick={() => {
							selecting = true;
							picked = [row.conversation.id];
						}}
					></button>
				{/if}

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
					{#if shown.all && !filter.search && !narrowedBy && (filter.view === 'unread' || filter.view === 'unanswered')}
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
							{filter.view === 'unread' ? 'Nothing unread' : 'Every chat answered'}
						</p>
						<p class="mt-1 text-xs muted">
							{filter.view === 'unread'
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

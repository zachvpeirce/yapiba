<script lang="ts">
	import { untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import { displayName } from '#lib/contact.ts';
	import { nextBirthday } from '#lib/people.ts';
	import { ago, dueText } from '#lib/rules.ts';
	import { addPerson, data, tierColor } from '#lib/store.svelte.ts';
	import { TIER, TIER_DOT, TYPE } from '#lib/style.ts';
	import { buildInboxTaskSignals } from '#lib/taskSignals.ts';
	import { taskTouched } from '#lib/taskTouch.svelte.ts';
	import { tierNames } from '#lib/tiers.ts';
	import type { Channel, Tier } from '#lib/types.ts';

	let { onquickjump }: { onquickjump?: () => void } = $props();

	let search = $state('');
	let tierFilter = $state<Tier | 'all'>('all');
	let showFilters = $state(false);
	let showArchived = $state(false);
	const now = $derived(clock.now);

	const PEOPLE_BATCH = 80;
	let visibleLimit = $state(PEOPLE_BATCH);

	const taskSignals = $derived(buildInboxTaskSignals(data.tasks, data.people, now, taskTouched));
	const filtering = $derived(!!search.trim() || tierFilter !== 'all');
	const calm = $derived(page.data.general?.calmCounts ?? true);

	const found = $derived.by(() => {
		const q = search.trim().toLowerCase();
		return data.people
			.filter((p) => {
				if (tierFilter !== 'all' && p.tier !== tierFilter) return false;
				if (!q) return true;
				return [
					displayName(p),
					p.nickname,
					p.about,
					...p.labels,
					...p.organizations.map((o) => o.name),
					...p.emails.map((e) => e.value),
					...p.phones.map((n) => n.value),
					...p.identities.map((i) => i.handle)
				].some((v) => v?.toLowerCase().includes(q));
			})
			.sort((a, b) => displayName(a).localeCompare(displayName(b)));
	});
	const matches = $derived(found.filter((p) => !p.archivedAt));
	const visibleMatches = $derived(matches.slice(0, visibleLimit));
	const hasMorePeople = $derived(matches.length > visibleLimit);
	const archived = $derived(found.filter((p) => p.archivedAt));
	const total = $derived(data.people.filter((p) => !p.archivedAt).length);
	const archivedShown = $derived(showArchived || search.trim() ? archived : []);
	const exact = $derived(
		data.people.some((p) => displayName(p).toLowerCase() === search.trim().toLowerCase())
	);

	function morePeople(node: HTMLElement) {
		const watcher = new IntersectionObserver(([entry]) => {
			if (entry.isIntersecting) visibleLimit += PEOPLE_BATCH;
		});
		watcher.observe(node);
		return () => watcher.disconnect();
	}

	// When a filter or search hides the currently open person, clear the active pane cleanly.
	let prevFilterKey = untrack(() => `${tierFilter}\n${search.trim()}`);
	$effect(() => {
		const nextKey = `${tierFilter}\n${search.trim()}`;
		if (nextKey === prevFilterKey) return;
		prevFilterKey = nextKey;
		visibleLimit = PEOPLE_BATCH;
		untrack(() => {
			const id = page.params.id;
			if (!filtering || !id) return;
			const stillShown = matches.some((p) => p.id === id) || archivedShown.some((p) => p.id === id);
			if (!stillShown) {
				goto(resolve('/people'), { replaceState: true, reset: false });
			}
		});
	});

	function uniqueChannels(identities: { channel: Channel }[]): Channel[] {
		return [...new Set(identities.map((i) => i.channel))];
	}

	async function add() {
		const name = search.trim();
		if (!name) return;
		const id = addPerson(name);
		search = '';
		await goto(resolve('/people/[id]', { id }));
	}

	function searchKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter') return;
		if (matches.length === 1) {
			event.preventDefault();
			goto(resolve('/people/[id]', { id: matches[0].id }));
		} else if (!matches.length && search.trim() && !exact) {
			event.preventDefault();
			add();
		}
	}

	const isRootPeople = $derived(page.url.pathname === resolve('/people'));

	function listShortcut(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey || !matches.length) return;
		const el = event.target as HTMLElement | null;
		const tag = el?.tagName;
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) return;
		if (event.key !== 'j' && event.key !== 'k') return;
		event.preventDefault();
		const idx = matches.findIndex((p) => p.id === page.params.id);
		const nextIdx =
			event.key === 'j'
				? idx < 0
					? 0
					: Math.min(idx + 1, matches.length - 1)
				: idx <= 0
					? 0
					: idx - 1;
		const target = matches[nextIdx];
		if (nextIdx >= visibleLimit) visibleLimit = nextIdx + 20;
		if (target) goto(resolve('/people/[id]', { id: target.id }));
	}
</script>

<svelte:window onkeydown={listShortcut} />

<!-- Sticky header matching InboxList -->
<header class="shrink-0 border-b border-hairline surface-panel px-3 pt-3 pb-2.5">
	<div class="flex items-center justify-between gap-2">
		{#if isRootPeople}
			<h1 class="text-base font-extrabold tracking-tight">People</h1>
		{:else}
			<h2 class="text-base font-extrabold tracking-tight">People</h2>
		{/if}
		<div class="flex items-center gap-1">
			<!-- With calm counts, totals appear only when searching or filtering -->
			{#if !filtering && !calm && total}
				<span class="mr-1 text-[11px] font-semibold muted tabular-nums">{total}</span>
			{/if}
			{#if filtering}
				<span class="mr-1 text-[11px] font-semibold muted tabular-nums">
					{matches.length} of {total}
				</span>
				<button
					class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
					onclick={() => {
						search = '';
						tierFilter = 'all';
					}}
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
			<a
				href={resolve('/settings/contacts')}
				class="btn-quiet !min-h-7 !px-2 pointer-coarse:!min-h-10"
			>
				Google sync
			</a>
		</div>
	</div>

	<div class="mt-2 flex items-center gap-1.5">
		<input
			bind:value={search}
			onkeydown={searchKeydown}
			type="search"
			aria-label="Search or add a person"
			placeholder="Search, or type a new name…"
			class="min-w-0 flex-1 field !py-1.5"
		/>
		<button
			type="button"
			class="toggle !min-h-8 !px-2"
			aria-pressed={showFilters || tierFilter !== 'all'}
			aria-expanded={showFilters}
			title="Filter by tier"
			aria-label="Filter by tier"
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
		</button>
	</div>

	{#if showFilters}
		<div class="mt-2 flex items-center gap-2 border-t border-hairline pt-2">
			<label class="flex flex-1 items-center gap-2 text-xs font-semibold">
				<span class="muted">Tier</span>
				<select
					bind:value={tierFilter}
					class="min-w-0 flex-1 field !py-1 text-xs"
					aria-label="Filter by tier"
				>
					<option value="all">All tiers</option>
					{#each tierNames(data.tierSettings) as t (t)}<option value={t}>{t}</option>{/each}
				</select>
			</label>
			{#if tierFilter !== 'all'}
				<button
					type="button"
					class="btn-quiet min-h-7 px-2 text-xs pointer-coarse:min-h-10"
					onclick={() => (tierFilter = 'all')}
				>
					Reset
				</button>
			{/if}
		</div>
	{/if}
</header>

<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
	<ul class="divide-y divide-slate-200/60 dark:divide-slate-800/70">
		{#each visibleMatches as p (p.id)}
			{@const last = data.lastContact[p.id]}
			{@const birthday = p.birthday && nextBirthday(p.birthday, now)}
			{@const channels = uniqueChannels(p.identities)}
			{@const unconfirmed = p.identities.some((i) => !i.confirmed)}
			{@const sig = taskSignals.get(p.id)}
			{@const current = page.params.id === p.id}
			<li>
				<a
					href={resolve('/people/[id]', { id: p.id })}
					aria-current={current ? 'page' : undefined}
					class={[
						'flex items-start gap-2.5 border-l-[3px] px-3 py-2.5 transition-colors',
						current
							? 'border-l-blue-600 bg-blue-500/8 dark:bg-blue-500/12'
							: 'border-l-transparent hover:bg-slate-100/80 dark:hover:bg-slate-800/45'
					]}
				>
					<Avatar name={displayName(p)} />
					<span class="min-w-0 flex-1">
						<span class="flex items-center justify-between gap-2">
							<span class="truncate text-[13px] font-semibold">{displayName(p)}</span>
							{#if last}
								<span class="shrink-0 text-[11px] muted tabular-nums">{ago(last, now)}</span>
							{/if}
						</span>
						<span class="mt-0.5 flex items-center gap-1.5 truncate text-xs muted">
							<span
								class="inline-flex shrink-0 items-center gap-1 font-semibold {TIER[
									tierColor(p.tier)
								]}"
							>
								<span aria-hidden="true" class="size-1.5 rounded-full {TIER_DOT[tierColor(p.tier)]}"
								></span>
								{p.tier}
							</span>
							{#if p.about}
								<span aria-hidden="true" class="opacity-40">·</span>
								<span class="truncate">{p.about}</span>
							{/if}
						</span>
						{#if channels.length || (birthday && birthday.inDays <= 14) || p.doNotContact || unconfirmed || sig}
							<span class="mt-1.5 flex flex-wrap items-center gap-1.5">
								{#each channels as ch (ch)}
									<ChannelIcon channel={ch} bare tinted />
								{/each}
								{#if birthday && birthday.inDays <= 14}
									<span
										class="chip bg-rose-500/12 text-rose-700 ring-1 ring-rose-500/25 ring-inset dark:text-rose-300"
									>
										Birthday {birthday.inDays === 0 ? 'today' : `in ${birthday.inDays}d`}
									</span>
								{/if}
								{#if unconfirmed}
									<span
										class="chip bg-sky-500/12 text-sky-700 ring-1 ring-sky-500/25 ring-inset dark:text-sky-300"
									>
										Confirm handle
									</span>
								{/if}
								{#if p.doNotContact}
									<span class="chip bg-slate-500/12 text-slate-600 dark:text-slate-300">
										Do not contact
									</span>
								{/if}
								{#if sig}
									<span
										class={[
											'chip max-w-full truncate',
											sig.kind === 'past-due' || sig.kind === 'due-today'
												? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
												: 'bg-blue-500/10 text-blue-700 dark:text-blue-300'
										]}
									>
										<span
											aria-hidden="true"
											class="size-1.5 shrink-0 rounded-full {TYPE[sig.task.type].dot}"
										></span>
										<span class="truncate">
											{sig.task.dueOn && (sig.kind === 'past-due' || sig.kind === 'due-today')
												? dueText(sig.task.dueOn, now)
												: sig.task.title}
										</span>
									</span>
								{/if}
							</span>
						{/if}
					</span>
				</a>
			</li>
		{/each}
		{#if hasMorePeople}
			<li class="px-3 py-2 text-center" {@attach morePeople}>
				<button
					type="button"
					class="btn-quiet min-h-8 text-xs"
					onclick={() => (visibleLimit += PEOPLE_BATCH)}
				>
					Show more contacts
				</button>
			</li>
		{/if}
		{#if !total && !search.trim()}
			<li class="px-4 py-8 text-center text-xs muted">
				No one here yet. Type a name above to add someone.
			</li>
		{/if}
		{#if search.trim() && !matches.length && !archivedShown.length && !exact}
			<li class="px-4 pt-4 text-center text-xs muted">No one matches.</li>
		{/if}
		{#if search.trim() && !exact}
			<li class="p-3">
				<button class="btn-primary w-full" onclick={add}>+ Add “{search.trim()}”</button>
			</li>
		{/if}
	</ul>

	{#if archivedShown.length || (archived.length && !search.trim())}
		<section class="border-t border-hairline px-3 py-3" aria-label="Archived people">
			{#if !search.trim()}
				<button
					class="btn-quiet w-full justify-center"
					aria-expanded={showArchived}
					onclick={() => (showArchived = !showArchived)}
				>
					{showArchived ? 'Hide archived' : `${archived.length} archived`}
				</button>
			{:else}
				<h2 class="px-1 eyebrow">Archived</h2>
			{/if}
			<ul class="mt-1.5 space-y-1">
				{#each archivedShown as p (p.id)}
					<li>
						<a
							href={resolve('/people/[id]', { id: p.id })}
							aria-current={page.params.id === p.id ? 'page' : undefined}
							class="flex items-center gap-2.5 rounded-lg px-2.5 py-2 opacity-70 transition-colors hover:bg-slate-100 dark:hover:bg-slate-800/50"
						>
							<Avatar name={displayName(p)} size="sm" />
							<span class="truncate text-xs font-semibold">{displayName(p)}</span>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</div>

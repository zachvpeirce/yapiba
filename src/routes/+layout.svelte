<script lang="ts">
	import './layout.css';
	import { untrack } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import CommandPalette from '#lib/CommandPalette.svelte';
	import InboxList from '#lib/InboxList.svelte';
	import PeopleList from '#lib/PeopleList.svelte';
	import ShortcutsDialog from '#lib/ShortcutsDialog.svelte';
	import TaskPanel from '#lib/TaskPanel.svelte';
	import TroubleNotice from '#lib/TroubleNotice.svelte';
	import UndoBar from '#lib/UndoBar.svelte';
	import ZoneNotice from '#lib/ZoneNotice.svelte';
	import { formatTabTitle } from '#lib/alerts.ts';
	import { alertPrefs, alertState, startAlertWatcher } from '#lib/alerts.svelte.ts';
	import { setPaused } from '#lib/channels.svelte.ts';
	import { startClock } from '#lib/clock.svelte.ts';
	import { forgetPlaceUnless } from '#lib/place.ts';
	import { mayLeave } from '#lib/profileEditing.svelte.ts';
	import favicon from '#lib/assets/favicon.svg';
	import { displayName } from '#lib/contact.ts';
	import { signOut } from '#lib/signin.ts';
	import { conversation, person } from '#lib/store.svelte.ts';
	import { autosave, hydrate, sync } from '#lib/sync.svelte.ts';
	import { undo } from '#lib/undo.svelte.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	// Filled before the screens are created, and again whenever the server is re-read.
	let lastHydrated = untrack(() => data.records);
	untrack(() => hydrate(lastHydrated));
	$effect.pre(() => {
		const records = data.records;
		if (records === lastHydrated) return;
		lastHydrated = records;
		untrack(() => hydrate(records));
	});
	// Which channels are switched off, for the send button and the channel marks.
	$effect.pre(() => {
		const paused = data.records?.paused ?? [];
		const trouble = data.records?.trouble;
		const channels = data.records?.channels ?? [];
		untrack(() => setPaused(paused, trouble, channels));
	});
	autosave();
	startClock();
	// A place on someone's tabs is only for going back and forth between them.
	$effect(() => forgetPlaceUnless(page.params.id));
	beforeNavigate(({ to, willUnload, cancel }) => {
		if (!mayLeave(to?.params?.id, willUnload)) cancel();
	});

	let paletteOpen = $state(false);
	let shortcutsOpen = $state(false);
	let quickTaskId = $state<string | null>(null);

	$effect(() => {
		const openPalette = () => (paletteOpen = true);
		window.addEventListener('yap:quickjump', openPalette);
		return () => window.removeEventListener('yap:quickjump', openPalette);
	});

	function globalKeydown(event: KeyboardEvent) {
		if (!data.records || alone) return;
		if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault();
			paletteOpen = !paletteOpen;
			return;
		}
		if (event.key === '?' && !event.metaKey && !event.ctrlKey && !event.altKey) {
			const el = event.target as HTMLElement | null;
			const tag = el?.tagName;
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable)
				return;
			event.preventDefault();
			shortcutsOpen = !shortcutsOpen;
		}
	}

	// Phones show one screen at a time; wide screens show the list and chat side by side.
	const inLogin = $derived(page.url.pathname === resolve('/login'));
	// Sign-in and first-run setup have the whole window: there is nothing yet to put beside them.
	const alone = $derived(inLogin || page.url.pathname === resolve('/setup'));
	const inPeople = $derived(page.url.pathname.startsWith(resolve('/people')));
	const inTasks = $derived(page.url.pathname === resolve('/tasks'));
	const inSettings = $derived(page.url.pathname.startsWith(resolve('/settings')));
	const atList = $derived(
		page.url.pathname === resolve('/messages') || page.url.pathname === resolve('/people')
	);
	const sections = $derived([
		{
			href: resolve('/tasks'),
			label: 'Tasks',
			icon: 'M4 4h4v16H4zM10 4h4v11h-4zM16 4h4v7h-4z',
			current: inTasks
		},
		{
			href: resolve('/messages'),
			label: 'Messages',
			icon: 'M4 5h16v11H9l-5 4z',
			current: !inLogin && !inPeople && !inTasks && !inSettings
		},
		{
			href: resolve('/people'),
			label: 'People',
			icon: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM4 20c1-4 4-5 8-5s7 1 8 5',
			current: inPeople
		},
		{
			href: resolve('/settings'),
			label: 'Settings',
			icon: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6',
			current: inSettings
		}
	]);

	// Which conversation is currently open on screen, so alerts skip the chat you're reading.
	const openConversationId = $derived(
		page.url.pathname.startsWith(`${resolve('/')}group/`)
			? page.params.id
			: (page.url.searchParams.get('chat') ??
					(page.params.id && !person(page.params.id) ? page.params.id : undefined))
	);
	startAlertWatcher(
		() => openConversationId,
		() => !!data.records
	);

	// The tab, history and app switcher say where you are.
	const heading = $derived.by(() => {
		const id = page.params.id ?? '';
		const who = person(id);
		if (who) return displayName(who);
		return conversation(id)?.title ?? sections.find((s) => s.current)?.label;
	});
	const titleCount = $derived(Math.max(alertState.unreadCount, alertState.testPulseCount));
	const pageTitle = $derived(
		data.records ? formatTabTitle(`${heading} · Yapiba`, titleCount, alertPrefs) : 'Yapiba'
	);
</script>

<svelte:window onkeydown={globalKeydown} />

<svelte:head>
	<title>{pageTitle}</title>
	<link rel="icon" href={favicon} />
	<link rel="manifest" href="/manifest.webmanifest" />
</svelte:head>

{#snippet banner(text: string)}
	<div
		role="alert"
		class="fixed inset-x-0 top-0 z-50 bg-rose-600 px-3 py-1.5 text-center text-xs font-bold text-white"
	>
		{text}
	</div>
{/snippet}

{#if !data.user || alone}
	{#if data.user?.liveBanner}
		{@render banner(data.user.liveBanner)}
	{/if}
	{@render children()}
{:else if !data.records}
	<main class="mx-auto flex h-dvh max-w-md flex-col justify-center p-6">
		<div class="card p-6">
			<h1 class="text-lg font-extrabold tracking-tight">You are signed in, {data.user.name}.</h1>
			<p class="mt-2 muted">This account has no access to the app's modules.</p>
			<button class="mt-4 btn" onclick={signOut}>Sign out</button>
		</div>
	</main>
{:else}
	{#if data.user.liveBanner}
		{@render banner(data.user.liveBanner)}
	{/if}
	<div class="flex h-dvh flex-col">
		{#if data.user.isOwner}<ZoneNotice />{/if}
		<div class="flex min-h-0 flex-1 flex-col lg:flex-row">
			<!--
			Slim icon rail on wide screens; thumb-friendly bottom bar on phones (hidden while
			inside a conversation or profile so the composer/content gets the full viewport).
		-->
			<nav
				aria-label="Sections"
				class={[
					'order-last shrink-0 items-center justify-around gap-1 border-t border-hairline bg-white/95 px-2 pt-1.5 pb-[max(0.4rem,env(safe-area-inset-bottom))] backdrop-blur lg:order-first lg:flex lg:w-[5.25rem] lg:flex-col lg:justify-start lg:border-t-0 lg:border-r lg:border-slate-800/80 lg:bg-slate-950 lg:px-2 lg:py-3 lg:text-slate-400 dark:bg-slate-950/95',
					atList || inTasks || inSettings ? 'flex' : 'hidden'
				]}
			>
				<!-- The rail is dark in both themes, so the inverted artwork suits it.
			     A mask would flatten the multi-colour art to its silhouette. -->
				<img
					src="/logo-inverted-small.svg"
					alt=""
					aria-hidden="true"
					class="mb-2 hidden size-9 lg:block"
				/>
				{#each sections as section (section.href)}
					<a
						href={section.href}
						aria-current={section.current ? 'page' : undefined}
						class={[
							'relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1.5 text-[11px] font-semibold transition-colors lg:w-full lg:flex-none lg:px-2 lg:py-2 lg:text-[10.5px]',
							section.current
								? 'text-blue-600 lg:bg-blue-500/18 lg:text-blue-300 dark:text-blue-400'
								: 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 lg:text-slate-400 lg:hover:bg-slate-800/70 lg:hover:text-slate-100 dark:text-slate-400 dark:hover:bg-slate-800/60 dark:hover:text-slate-100'
						]}
					>
						<span class="relative">
							<svg
								aria-hidden="true"
								viewBox="0 0 24 24"
								class={[
									'size-5 stroke-current stroke-2 transition-[fill]',
									section.current && section.label !== 'Settings' ? 'fill-current/20' : 'fill-none'
								]}
								stroke-linejoin="round"
								stroke-linecap="round"
							>
								<path d={section.icon} />
							</svg>
							{#if section.label === 'Messages' && alertState.unreadCount > 0}
								<span
									aria-hidden="true"
									class="absolute -top-0.5 -right-1 size-2 rounded-full bg-blue-500 ring-2 ring-white lg:ring-slate-950 dark:ring-slate-950"
								></span>
							{/if}
						</span>
						<span>{section.label}</span>
					</a>
				{/each}

				<!-- Global quick jump & fast capture (Cmd/Ctrl+K) + Shortcuts guide (?) -->
				<div class="hidden w-full flex-col gap-1 lg:mt-auto lg:flex">
					<button
						type="button"
						class="flex w-full cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border border-slate-800 bg-slate-900/70 px-1 py-2 text-[10px] font-semibold text-slate-200 transition-colors hover:border-slate-700 hover:bg-slate-800 hover:text-white"
						aria-label="Quick jump and capture (Command K)"
						title="Quick jump & capture (⌘K)"
						onclick={() => (paletteOpen = true)}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							class="size-4 fill-none stroke-current stroke-2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<circle cx="11" cy="11" r="7" />
							<path d="M20 20l-3.5-3.5" />
						</svg>
						<span class="font-mono text-[10px]">⌘K</span>
					</button>
					<button
						type="button"
						class="flex w-full cursor-pointer items-center justify-center rounded-lg px-2 py-1.5 text-[11px] font-semibold text-slate-400 transition-colors hover:bg-slate-800/80 hover:text-slate-100"
						aria-label="Shortcuts and symbols (?)"
						title="Shortcuts & symbols (?)"
						onclick={() => (shortcutsOpen = true)}
					>
						? Help
					</button>
				</div>

				{#if !data.user.local}
					<!-- On phones this lives in Settings so the four main tabs stay balanced. -->
					<button
						class="hidden cursor-pointer rounded-lg px-2 py-1.5 text-[11px] font-medium text-slate-400 transition-colors hover:bg-slate-800 hover:text-white lg:block"
						onclick={signOut}
					>
						Sign out
					</button>
				{/if}
			</nav>

			{#if inTasks || inSettings}
				<!-- The board and Settings need the whole width. -->
				<div class="flex min-h-0 min-w-0 flex-1 flex-col">
					{#if inTasks}<TroubleNotice />{/if}
					{@render children()}
				</div>
			{:else}
				<aside
					aria-label="Lists"
					class={[
						'relative min-h-0 flex-1 flex-col overflow-hidden surface-panel lg:flex lg:w-[23.5rem] lg:flex-none lg:border-r lg:border-hairline',
						atList ? 'flex' : 'hidden'
					]}
				>
					<!-- Messages says so in its own list. -->
					{#if inPeople}
						<TroubleNotice />
						<PeopleList onquickjump={() => (paletteOpen = true)} />
					{:else}
						<InboxList onquickjump={() => (paletteOpen = true)} />
					{/if}
				</aside>
				<div class={['min-h-0 min-w-0 flex-1 lg:block', atList && 'hidden']}>
					<!-- A fresh screen per page, so half-typed text never follows you to someone else. -->
					{#key page.url.pathname + page.url.search}
						{@render children()}
					{/key}
				</div>
			{/if}
		</div>
	</div>

	<CommandPalette
		bind:open={paletteOpen}
		onopentask={(id) => (quickTaskId = id)}
		onopenshortcuts={() => (shortcutsOpen = true)}
	/>
	<ShortcutsDialog bind:open={shortcutsOpen} />
	{#if quickTaskId}
		{#key quickTaskId}
			<TaskPanel taskId={quickTaskId} onclose={() => (quickTaskId = null)} />
		{/key}
	{/if}
{/if}

<!--
	Notices stay clear of both the bottom phone navigation bar, Settings tabs, and the chat composer.
	Bottom above the phone nav bar on root/settings screens; top-center inside chats/profiles;
	bottom-left above the list column on wide screens.
-->
<div
	class={[
		'pointer-events-none fixed inset-x-0 z-50 flex flex-col items-center gap-1.5 px-3 lg:top-auto lg:right-auto lg:bottom-3 lg:left-[5.25rem] lg:w-[23.5rem] lg:items-start',
		atList || inTasks || inSettings ? 'bottom-[calc(4.5rem+env(safe-area-inset-bottom))]' : 'top-3'
	]}
>
	{#if sync.message}
		<p
			role="status"
			class="pointer-events-auto max-w-full rounded-xl bg-amber-400 px-3.5 py-2 text-xs font-semibold text-slate-950 shadow-lg ring-1 ring-amber-500/30"
		>
			{sync.message}
		</p>
	{/if}

	{#if undo.offer && undo.inlineHost === 0}
		<UndoBar variant="floating" />
	{/if}
</div>

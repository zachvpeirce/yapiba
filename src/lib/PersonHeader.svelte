<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { displayName } from '#lib/contact.ts';
	import { askHasChat } from '#lib/messages.svelte.ts';
	import { setPersonArchived, tierColor } from '#lib/store.svelte.ts';
	import { TIER, TIER_DOT } from '#lib/style.ts';
	import type { Person } from '#lib/types.ts';

	let {
		who,
		tab,
		addingTask = false,
		onaddtask,
		peekOpen = false,
		ontogglepeek
	}: {
		who: Person;
		tab: 'messages' | 'profile';
		addingTask?: boolean;
		/** Compact + Task toggle embedded cleanly in the header bar instead of taking its own row. */
		onaddtask?: () => void;
		/** Desktop xl+ right-hand context drawer state (only passed from Messages). */
		peekOpen?: boolean;
		ontogglepeek?: () => void;
	} = $props();

	let noChat = $state(false);
	$effect(() => {
		const id = who.id;
		let stale = false;
		noChat = false;
		askHasChat(id)
			.then(({ has }) => !stale && (noChat = !has))
			.catch(() => {});
		return () => (stale = true);
	});

	const message = $derived(
		noChat && !who.archivedAt && !who.doNotContact
			? `${resolve('/messages/new')}?person=${encodeURIComponent(who.id)}`
			: undefined
	);

	const fromPeople = $derived(page.url.pathname.startsWith(resolve('/people')));
	const tabs = $derived([
		[
			'messages',
			'Messages',
			(fromPeople
				? resolve('/people/[id]/messages', { id: who.id })
				: resolve('/thread/[id]', { id: who.id })) + page.url.search
		],
		[
			'profile',
			'Profile',
			(fromPeople
				? resolve('/people/[id]', { id: who.id })
				: resolve('/thread/[id]/profile', { id: who.id })) + page.url.search
		]
	]);
	const preferred = $derived(who.identities.find((i) => i.preferred)?.channel);
	/** The phone header has no room for both: the name wins and the badge drops to the second line. */
	const roomy = $derived(page.url.pathname.startsWith(resolve('/people')));
	/** Beside the context panel the second line is too tight for the "about" line too. */
	const tight = $derived(ontogglepeek && peekOpen);
	/** On is a tint here, not solid blue: these sit beside the tabs and should not shout. */
	const control =
		'toggle !min-h-8 text-xs aria-pressed:!border-blue-500/40 aria-pressed:!bg-blue-500/12 aria-pressed:!text-blue-700 aria-pressed:!shadow-none pointer-coarse:!min-h-11 dark:aria-pressed:!text-blue-300';
</script>

<div class="flex items-center gap-2 sm:gap-2.5">
	<a
		href={fromPeople ? resolve('/people') : resolve('/messages')}
		class="btn-quiet min-h-9 min-w-9 !px-1.5 lg:hidden"
		aria-label="Back to the list"
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class="size-4 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M10 3.5 5.5 8 10 12.5" />
		</svg>
	</a>
	<span class="sm:hidden"><Avatar name={displayName(who)} size="sm" /></span>
	<span class="max-sm:hidden"><Avatar name={displayName(who)} /></span>
	<div class="min-w-0 flex-1">
		<div class="flex items-center gap-2">
			<h1 class="min-w-0 flex-1 truncate text-sm font-extrabold tracking-tight sm:text-base">
				{displayName(who)}
			</h1>
			{#if who.doNotContact && roomy}
				<span class="chip shrink-0 bg-slate-500/15 text-slate-600 dark:text-slate-300">
					Do not contact
				</span>
			{/if}
		</div>
		<p class="mt-0.5 flex items-center gap-1.5 truncate text-xs muted">
			{#if who.doNotContact && !roomy}
				<span class="chip shrink-0 bg-slate-500/15 text-slate-600 dark:text-slate-300">
					Do not contact
				</span>
			{/if}
			<span
				class="inline-flex shrink-0 items-center gap-1 font-semibold {TIER[tierColor(who.tier)]}"
			>
				<span aria-hidden="true" class="size-1.5 rounded-full {TIER_DOT[tierColor(who.tier)]}"
				></span>
				{who.tier}
			</span>
			{#if preferred}
				<span aria-hidden="true" class="opacity-40">·</span>
				<ChannelIcon channel={preferred} bare tinted />
			{/if}
			{#if who.about && !tight}
				<span aria-hidden="true" class="hidden opacity-40 sm:inline">·</span>
				<span class="hidden truncate sm:inline">{who.about}</span>
			{/if}
		</p>
	</div>

	<div class="flex shrink-0 items-center gap-1.5">
		{#if message}
			<a
				class="btn-primary !min-h-8 !px-2.5 text-xs max-sm:hidden pointer-coarse:!min-h-11"
				href={message}
			>
				Message
			</a>
		{/if}
		{#if onaddtask && !who.archivedAt}
			<button
				type="button"
				class="{control} !px-2 sm:!px-2.5"
				aria-pressed={addingTask}
				aria-expanded={addingTask}
				aria-label="Add a task for {displayName(who)}"
				title="Add a task for {displayName(who)}"
				onclick={onaddtask}
			>
				<span aria-hidden="true">+</span>
				<span class="max-sm:hidden">Task</span>
			</button>
		{/if}
		<nav
			class="flex h-8 shrink-0 rounded-lg border border-hairline bg-slate-100/80 p-0.5 text-center text-xs font-semibold dark:bg-slate-900 pointer-coarse:h-11"
			aria-label="About {displayName(who)}"
		>
			{#each tabs as [key, label, href] (key)}
				<a
					{href}
					aria-current={tab === key ? 'page' : undefined}
					class={[
						'flex items-center justify-center rounded-md px-2.5',
						tab === key
							? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-900/10 dark:bg-slate-700/70 dark:text-white dark:ring-0'
							: 'muted hover:text-slate-900 dark:hover:text-white'
					]}
				>
					{label}
				</a>
			{/each}
		</nav>
		{#if ontogglepeek}
			<button
				type="button"
				class="{control} hidden !w-8 !px-0 xl:inline-flex pointer-coarse:!w-11"
				aria-pressed={peekOpen}
				aria-expanded={peekOpen}
				aria-label="{peekOpen ? 'Hide' : 'Show'} contact context"
				title="{peekOpen ? 'Hide' : 'Show'} contact context"
				onclick={ontogglepeek}
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					class="size-4 fill-none stroke-current stroke-2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<rect x="3" y="4" width="18" height="16" rx="2" />
					<path d="M15 4v16" />
				</svg>
			</button>
		{/if}
	</div>
</div>

<!-- On a phone the header has no room for it without cutting the name off. -->
{#if message}
	<a class="mt-2 btn-primary min-h-10 w-full justify-center text-xs sm:hidden" href={message}>
		Message
	</a>
{/if}

{#if who.archivedAt}
	<div class="mt-2 flex items-center gap-2 card-subtle px-3 py-1.5">
		<p class="flex-1 text-xs" role="status">Archived. Their tasks are hidden.</p>
		<button
			class="btn-primary min-h-7 pointer-coarse:min-h-10"
			onclick={() => setPersonArchived(who.id, false)}
		>
			Restore
		</button>
	</div>
{/if}

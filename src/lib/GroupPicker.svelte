<!-- One person's groups, however many: newest activity first, with search. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { finder } from '#lib/find.svelte.ts';
	import { ago } from '#lib/rules.ts';
	import { groupHref } from '#lib/links.ts';
	import { isUnread } from '#lib/store.svelte.ts';
	import type { Conversation } from '#lib/types.ts';

	let { groups, personId }: { groups: Conversation[]; personId: string } = $props();

	let search = $state('');
	const matching = finder(() => search, ['groups']);
	const found = $derived(groups.filter((g) => matching.groups?.has(g.id) ?? true));
	const fromPeople = $derived(page.url.pathname.startsWith(resolve('/people')));
</script>

<div class="mt-2 card p-2">
	<input
		bind:value={search}
		type="search"
		class="w-full field"
		aria-label="Search groups"
		placeholder="Search groups"
	/>
	<ul class="relative mt-1.5 max-h-60 overflow-y-auto">
		{#each found as g (g.id)}
			{@const unread = isUnread(g)}
			<li>
				<a
					class="relative flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
					href={groupHref(g.id, personId, fromPeople)}
				>
					<span class={['size-2 shrink-0 rounded-full', unread && 'bg-blue-500']}></span>
					<span class={['min-w-0 flex-1 truncate', unread && 'font-black']}>
						{g.title}
						{#if unread}<span class="sr-only">(unread)</span>{/if}
					</span>
					{#if g.lastAt}
						<span class="shrink-0 text-[11px] muted">{ago(g.lastAt, new Date())}</span>
					{/if}
				</a>
			</li>
		{:else}
			<li class="px-2 py-1.5 text-xs muted">No group by that name.</li>
		{/each}
	</ul>
</div>

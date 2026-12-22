<!-- A group belongs to no one person, so it has no profile to switch to. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { displayName } from '#lib/contact.ts';
	import { person } from '#lib/store.svelte.ts';
	import type { Conversation } from '#lib/types.ts';

	let { group }: { group: Conversation } = $props();

	let showMembers = $state(false);

	const title = $derived(group.title ?? 'Group');
	const members = $derived(group.participantIds.flatMap((id) => person(id) ?? []));
	const totalOthers = $derived(members.length + (group.unknown?.length ?? 0));
	const from = $derived(person(page.url.searchParams.get('from') ?? ''));
	const back = $derived.by(() => {
		if (!from) return resolve('/messages');
		const id = from.id;
		return page.url.searchParams.get('section') === 'people'
			? resolve('/people/[id]/messages', { id })
			: resolve('/thread/[id]', { id });
	});
</script>

{#if from}
	<a class="mb-1 btn-quiet !min-h-7 !px-1.5" href={back}>
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class="size-3.5 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M10 3.5 5.5 8 10 12.5" />
		</svg>
		Back to {displayName(from)}
	</a>
{/if}
<div class="flex items-center gap-2.5">
	{#if !from}
		<a
			href={back}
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
	{/if}
	<Avatar name={title} />
	<div class="min-w-0 flex-1">
		<h1 class="truncate text-sm font-extrabold tracking-tight sm:text-base">{title}</h1>
		<div class="mt-0.5 flex flex-wrap items-center gap-1.5">
			<ChannelIcon channel={group.channel} text={group.channel} />
			<span class="chip bg-slate-500/10 text-slate-600 dark:text-slate-300">Group</span>
		</div>
	</div>
	<!-- Progressive disclosure: keeps large groups from stealing half the viewport -->
	<button
		type="button"
		class="toggle !min-h-8 !px-2.5 text-xs"
		aria-expanded={showMembers}
		onclick={() => (showMembers = !showMembers)}
	>
		<span>{totalOthers + 1} people</span>
		<svg
			aria-hidden="true"
			viewBox="0 0 16 16"
			class={[
				'size-3.5 fill-none stroke-current stroke-2 transition-transform duration-150',
				showMembers && 'rotate-180'
			]}
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M4 6.5 8 10.5 12 6.5" />
		</svg>
	</button>
</div>

{#if showMembers}
	<ul
		class="anim-popover mt-2 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-2"
		aria-label="Participants"
	>
		{#each members as member (member.id)}
			<li>
				<a
					class="inline-flex items-center gap-1.5 rounded-lg border border-hairline surface-panel px-2 py-1 text-xs font-semibold transition-colors hover:border-blue-500/70 hover:text-blue-700 dark:hover:text-blue-300"
					href={resolve('/people/[id]', { id: member.id })}
				>
					<Avatar name={displayName(member)} size="xs" />
					{displayName(member)}
				</a>
			</li>
		{/each}
		{#each group.unknown ?? [] as stranger (stranger.identityId)}
			<li class="pill-clause">{stranger.name}</li>
		{/each}
		<li class="text-xs muted">and you</li>
	</ul>
{/if}

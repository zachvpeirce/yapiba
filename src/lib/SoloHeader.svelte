<!-- A conversation with someone no contact is linked to: there is no profile yet. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import type { Conversation } from '#lib/types.ts';

	let { conversation }: { conversation: Conversation } = $props();

	const title = $derived(conversation.title ?? 'Unknown');
	const handle = $derived(conversation.unknown?.[0]?.handle);
</script>

<div class="flex items-center gap-2 sm:gap-2.5">
	<a
		href={resolve('/messages')}
		class="btn-quiet min-w-9 !px-1.5 lg:hidden"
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
	<span class="sm:hidden"><Avatar name={title} size="sm" /></span>
	<span class="max-sm:hidden"><Avatar name={title} /></span>
	<div class="min-w-0 flex-1">
		<h1 class="truncate text-sm font-extrabold tracking-tight sm:text-base">{title}</h1>
		<p class="mt-0.5 flex items-center gap-1.5 text-xs muted">
			<ChannelIcon channel={conversation.channel} text={conversation.channel} />
			{#if handle && handle !== title}
				<span class="truncate">{handle}</span>
				<CopyButton value={handle} label="Copy handle" compact />
			{/if}
		</p>
	</div>
</div>

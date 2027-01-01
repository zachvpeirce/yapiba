<!-- A few messages quoted by id: whose, what, when. Text only, never markup. -->
<script lang="ts">
	import RichText from '#lib/RichText.svelte';
	import { timeZone } from '#lib/general.ts';
	import { person } from '#lib/store.svelte.ts';
	import type { Message } from '#lib/types.ts';

	let { messages, marked = [] }: { messages: Message[]; marked?: string[] } = $props();

	const when = (at: Date) =>
		at.toLocaleString('en-US', {
			timeZone: timeZone(),
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});
	const from = (m: Message) =>
		m.senderId === 'me' ? 'You' : (person(m.senderId)?.name.given ?? m.senderName ?? 'Them');
</script>

<ul class="space-y-1.5">
	{#each messages as m (`${m.conversationId} ${m.id}`)}
		{@const source = marked.includes(m.id)}
		<li
			class={[
				'flex justify-between gap-2 text-xs leading-snug',
				source && '-mx-1.5 rounded-md bg-blue-500/10 px-1.5 py-1 ring-1 ring-blue-500/30'
			]}
		>
			<span class="min-w-0 break-words">
				{#if source}<span class="sr-only">Source message. </span>{/if}
				<strong class="font-semibold">{from(m)}:</strong>
				{#if m.deleted}
					<span class="muted italic">Message deleted</span>
				{:else}
					<RichText text={m.text} compactUrls />
				{/if}
			</span>
			<span class="shrink-0 text-[11px] muted tabular-nums">{when(m.at)}</span>
		</li>
	{/each}
</ul>

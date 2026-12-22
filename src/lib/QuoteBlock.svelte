<!--
	The message a message answers, shown above it as a quote. Its words are untrusted: text only.
	`onjump` scrolls to the original where it is on screen.
-->
<script lang="ts">
	import type { Quote } from '#lib/types.ts';

	let {
		quote,
		name,
		onbubble = false,
		onjump
	}: {
		quote: Quote;
		/** Who it was from, if not you: the contact's name or the network's. */
		name?: string;
		/** On a colored outgoing bubble of yours, so it needs light colours. */
		onbubble?: boolean;
		onjump?: () => void;
	} = $props();

	const who = $derived(quote.mine ? 'You' : (name ?? quote.senderName ?? 'Message'));
</script>

<button
	type="button"
	class={[
		'mb-1 block w-full max-w-full min-w-0 cursor-pointer rounded border-l-4 px-2 py-1 text-left text-xs',
		onbubble
			? 'border-white/80 bg-black/20 hover:bg-black/30'
			: 'border-blue-500 bg-slate-500/10 hover:bg-slate-500/20'
	]}
	onclick={onjump}
	title="Go to the message"
>
	<span
		class={[
			'block truncate font-bold',
			onbubble ? 'text-white' : 'text-blue-600 dark:text-blue-400'
		]}
	>
		{who}
	</span>
	<span class="line-clamp-2 break-words whitespace-pre-wrap opacity-90">
		{#if quote.deleted}
			<span class="italic">Message deleted</span>
		{:else if quote.text}
			{quote.text}
		{:else}
			<span class="italic">Earlier message</span>
		{/if}
	</span>
</button>

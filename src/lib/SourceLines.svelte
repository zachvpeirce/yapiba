<!-- What something was made from: its source messages, and those around them at the time. -->
<script lang="ts">
	import MessageLines from '#lib/MessageLines.svelte';
	import { askAround } from '#lib/messages.svelte.ts';
	import type { Message } from '#lib/types.ts';

	let {
		conversationId,
		messageIds = [],
		until
	}: { conversationId: string; messageIds?: string[]; until: Date } = $props();

	let got = $state.raw<{ messages: Message[]; missing: boolean }>();
	$effect(() => {
		askAround({ conversationId, ids: [...messageIds], until })
			.then((answer) => (got = answer))
			// The rest of the panel works without it.
			.catch(() => {});
	});
</script>

{#if got}
	{#if got.missing}
		<p class="mb-1.5 text-[11px] muted" role="status">The source message is no longer here.</p>
	{/if}
	<MessageLines messages={got.messages} marked={messageIds} />
{/if}

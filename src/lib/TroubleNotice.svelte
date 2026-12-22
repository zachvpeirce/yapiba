<!--
	A thin line in the page, not a floating notice: it can last for hours, so it pushes the content
	down instead of covering it, and goes away by itself once reading works again.
-->
<script lang="ts">
	import { resolve } from '$app/paths';
	import { channelState } from '#lib/channels.svelte.ts';
</script>

{#if channelState.trouble}
	<div role="status" class="shrink-0 bg-amber-500 text-xs font-semibold text-slate-950">
		<a href={resolve('/settings/channels')} class="block px-3 py-1.5">
			Messages are not coming in right now. See why
		</a>
	</div>
{/if}

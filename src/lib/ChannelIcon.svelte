<!--
	A channel as a small coloured icon. The name is still there for screen readers and on hover.
	Pass `text` where the words matter, such as where a reply will go.
	The drawings are our own simple likenesses, so nothing is fetched or added.
-->
<script lang="ts">
	import { isPaused } from '#lib/channels.svelte.ts';
	import { channelChip, channelText } from '#lib/style.ts';
	import type { Channel } from '#lib/types.ts';

	let {
		channel,
		text,
		bare = false,
		tinted = false
	}: {
		channel: Channel;
		text?: string;
		bare?: boolean;
		/** When `bare`, tint the icon with the channel's signature colour instead of inheriting. */
		tinted?: boolean;
	} = $props();

	const paused = $derived(isPaused(channel));

	/** Generic speech bubble fallback for unknown networks. */
	const FALLBACK_ICON = 'M4 5h16v11H9l-5 4z';

	const ICONS: Record<string, string> = {
		// A round bubble holding a handset.
		WhatsApp:
			'M4 20l1.3-4A8.5 8.5 0 1 1 8.2 18.8zM9 8.5c0 3.5 3 6.500 6.5 6.500l1-1.500-2.300-1.200-1 1c-1.200-.500-2.300-1.600-2.800-2.800l1-1L10.200 7.200z',
		SMS: 'M4 5h16v11H9l-5 4zM8 10.500h.01M12 10.500h.01M16 10.500h.01',
		// A handset.
		'Google Voice':
			'M6 3h3l2 5-2.500 1.500a12 12 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z',
		Instagram:
			'M8 3h8a5 5 0 0 1 5 5v8a5 5 0 0 1-5 5H8a5 5 0 0 1-5-5V8a5 5 0 0 1 5-5zM12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM17 7h.01',
		// A bubble with a zigzag.
		Messenger:
			'M12 3c-5 0-9 3.700-9 8.400 0 2.500 1.100 4.600 3 6.100V21l3-1.600c1 .300 2 .400 3 .400 5 0 9-3.700 9-8.400S17 3 12 3zM7 14l3.500-4 3 2.500L17 9',
		// A bubble inside a broken ring.
		Signal:
			'M12 6.500a5.500 5.500 0 0 0-4.800 8.200L6.500 17.500l2.800-.700A5.500 5.500 0 1 0 12 6.500zM9 3a9.500 9.500 0 0 1 6 0M21 9a9.500 9.500 0 0 1 0 6M15 21a9.500 9.500 0 0 1-6 0M3 15a9.500 9.500 0 0 1 0-6',
		// A paper plane.
		Telegram: 'M21 4L3 11l6 2.500L18 7l-7 8v5l3-3.500 4 3z',
		// A rounded bubble with a tail.
		Line: 'M12 4c-4.400 0-8 2.800-8 6.300 0 3.100 2.800 5.700 6.600 6.200L10 20l3.500-3.300C16.700 16 20 13.400 20 10.300 20 6.800 16.400 4 12 4z',
		Email: 'M3 6h18v12H3zM3.500 6.500L12 13l8.500-6.500',
		iMessage: 'M4 5h16v11H9l-5 4z',
		'Google Messages': 'M4 5h16v11H9l-5 4zM8 10.5h8M8 13.5h5',
		'Google Chat': 'M4 5h16v11H9l-5 4z',
		Slack: 'M6 10h12M6 14h12M10 6v12M14 6v12',
		Discord: 'M7 8a9 9 0 0 1 10 0l1 8a11 11 0 0 1-4 1.5l-1-1.5h-2l-1 1.5A11 11 0 0 1 6 16z',
		LinkedIn: 'M4 4h16v16H4zM8 11v5M8 8h.01M12 16v-5a2 2 0 0 1 4 0v5',
		X: 'M5 5l14 14M19 5L5 19',
		// Not channels: the ways on a profile that no app carries.
		Phone:
			'M6 3h3l2 5-2.500 1.500a12 12 0 0 0 6 6L16 13l5 2v3a3 3 0 0 1-3 3A15 15 0 0 1 3 6a3 3 0 0 1 3-3z',
		Website: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18-3-3-3-15 0-18z',
		Address: 'M12 21s7-6 7-11a7 7 0 1 0-14 0c0 5 7 11 7 11zM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'
	};
</script>

<span
	title={paused ? `${channel} (paused)` : channel}
	class={[
		bare
			? ['inline-flex items-center gap-1', tinted && channelText(channel)]
			: ['chip', channelChip(channel)],
		paused && 'opacity-50'
	]}
>
	<svg
		aria-hidden="true"
		viewBox="0 0 24 24"
		class="size-3.5 shrink-0 fill-none stroke-current stroke-2"
		stroke-linecap="round"
		stroke-linejoin="round"
	>
		<path d={ICONS[channel] ?? FALLBACK_ICON} />
	</svg>
	{#if text}<span class="truncate">{text}</span>{:else}<span class="sr-only">{channel}</span>{/if}
	<!-- The words already say so where they include it, as on the Send button. -->
	{#if paused && !text?.includes('paused')}<span class="sr-only">(paused)</span>{/if}
</span>

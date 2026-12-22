<!--
	Where a conversation stands, as a small mark. The filters use the same marks, so they are
	the key. Solid blue dot: unread. Subtle amber reply arrow: needs a reply (unanswered).
	Teal clock with pencil: scheduled message pending. Teal pencil: solid for a draft you wrote,
	outline for a suggested reply.
-->
<script lang="ts" module>
	export const STATUS = {
		unread: { label: 'Unread', colour: 'text-blue-600 dark:text-blue-400' },
		unanswered: { label: 'Unanswered', colour: 'text-amber-600/80 dark:text-amber-400/80' },
		scheduled: { label: 'Scheduled message', colour: 'text-teal-600 dark:text-teal-400' },
		drafted: { label: 'Your draft', colour: 'text-teal-600 dark:text-teal-400' },
		suggested: { label: 'Suggested reply', colour: 'text-teal-600 dark:text-teal-400' }
	};
	export type Status = keyof typeof STATUS;
</script>

<script lang="ts">
	// `decorative` where the words are already written beside the mark.
	let { status, decorative = false }: { status: Status; decorative?: boolean } = $props();
</script>

<!-- White inside a pressed filter, where its own colour would be lost. -->
<span
	title={decorative ? undefined : STATUS[status].label}
	class="inline-flex size-3.5 shrink-0 items-center justify-center in-[[aria-pressed=true]]:text-white {STATUS[
		status
	].colour}"
>
	{#if status === 'unread'}
		<span class="size-2.5 rounded-full bg-current"></span>
	{:else if status === 'unanswered'}
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			class="size-3.5 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v3" />
		</svg>
	{:else if status === 'scheduled'}
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			class="size-3.5 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M21 12a9 9 0 1 0-9.972 8.948q.48.051.972.052" />
			<path d="M12 7v5l2 2m4.42 1.61a2.1 2.1 0 0 1 2.97 2.97L18 22h-3v-3z" />
		</svg>
	{:else}
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			class={[
				'size-3.5 stroke-current stroke-2',
				status === 'drafted' ? 'fill-current' : 'fill-none'
			]}
			stroke-linejoin="round"
		>
			<path d="M3 21l1.5-5.5L16 4l4 4L8.500 19.500z" />
		</svg>
	{/if}
	{#if !decorative}<span class="sr-only">{STATUS[status].label}</span>{/if}
</span>

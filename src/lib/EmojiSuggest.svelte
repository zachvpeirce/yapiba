<!--
	The list that opens above the reply box while a ":shortcut" is being typed. Focus stays in the
	box (the box owns the keys: Messages.svelte), so this only shows the choices and hears a tap.
-->
<script lang="ts">
	import type { Emoji } from '#lib/emoji.ts';

	let {
		id,
		choices,
		active,
		onpick
	}: {
		id: string;
		choices: Emoji[];
		/** Index of the highlighted one. */
		active: number;
		onpick: (emoji: Emoji) => void;
	} = $props();
</script>

<ul
	{id}
	role="listbox"
	aria-label="Emoji"
	class="absolute right-0 bottom-full left-0 z-20 mb-1 max-h-60 overflow-y-auto card p-1 text-slate-900 shadow-xl dark:text-slate-100"
>
	{#each choices as emoji, i (emoji.names[0])}
		<!-- Keys work from the box; this is for a tap. Mouse down, so the box keeps focus. -->
		<li
			id="{id}-{i}"
			role="option"
			aria-selected={i === active}
			class="flex min-h-9 cursor-pointer items-center gap-2 rounded px-2 text-sm font-semibold {i ===
			active
				? 'bg-blue-100 dark:bg-blue-950'
				: 'hover:bg-slate-100 dark:hover:bg-slate-800'}"
			onmousedown={(event) => {
				event.preventDefault();
				onpick(emoji);
			}}
		>
			<span aria-hidden="true" class="w-6 shrink-0 text-center text-lg leading-none">
				{emoji.char}
			</span>
			<span class="min-w-0 truncate">:{emoji.names[0]}:</span>
		</li>
	{/each}
</ul>

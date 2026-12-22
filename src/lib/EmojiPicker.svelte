<!--
	Lightweight searchable emoji popover powered by the already-installed emojibase-data.
	Lazy-loads the full index only when opened.
-->
<script lang="ts">
	import { onMount } from 'svelte';
	import { search, type Emoji } from '#lib/emoji.ts';
	import { loadEmoji } from '#lib/emojiData.ts';

	const POPULAR = [
		'👍',
		'❤️',
		'😂',
		'😊',
		'🙌',
		'🎉',
		'🙏',
		'🔥',
		'✨',
		'😍',
		'🤔',
		'😅',
		'😭',
		'😮',
		'👏',
		'💯',
		'✅',
		'👋',
		'🫶',
		'🥳',
		'😎',
		'🤗',
		'☕',
		'🌮'
	];

	let {
		onpick,
		onclose,
		align = 'left'
	}: {
		onpick: (char: string) => void;
		onclose: () => void;
		align?: 'left' | 'right';
	} = $props();

	let root = $state<HTMLElement>();
	let searchInput = $state<HTMLInputElement>();
	let query = $state('');
	let index = $state.raw<Emoji[]>([]);
	let loading = $state(false);

	onMount(() => {
		searchInput?.focus();
	});

	$effect(() => {
		queueMicrotask(() => searchInput?.focus());
	});

	$effect(() => {
		if (!index.length && !loading) {
			loading = true;
			loadEmoji()
				.then((loaded) => (index = loaded))
				.catch(() => {})
				.finally(() => (loading = false));
		}
	});

	const results = $derived(query.trim() ? search(index, query.trim(), 24) : []);
</script>

<svelte:window
	onkeydown={(e) => {
		if (e.key === 'Escape') {
			e.stopPropagation();
			onclose();
		}
	}}
	onpointerdown={(e) => {
		if (!root?.contains(e.target as Node)) onclose();
	}}
/>

<div
	bind:this={root}
	role="dialog"
	aria-label="Pick an emoji"
	class={[
		'anim-popover absolute bottom-full z-30 mb-1.5 w-72 max-w-[calc(100vw-2rem)] card p-2 shadow-xl',
		align === 'right' ? 'right-0' : 'left-0'
	]}
>
	<input
		bind:this={searchInput}
		bind:value={query}
		type="search"
		class="w-full field !py-1 text-xs"
		aria-label="Search emoji"
		placeholder="Search emoji (e.g. smile, heart, fire)"
	/>
	{#if query.trim()}
		<div class="mt-2 grid max-h-48 grid-cols-8 gap-0.5 overflow-y-auto">
			{#each results as emoji (emoji.names[0])}
				<button
					type="button"
					class="flex size-8 cursor-pointer items-center justify-center rounded-md text-lg transition-colors hover:bg-slate-200/70 dark:hover:bg-slate-800"
					title=":{emoji.names[0]}:"
					aria-label={emoji.names[0]}
					onclick={() => onpick(emoji.char)}
				>
					{emoji.char}
				</button>
			{:else}
				<p class="col-span-8 py-3 text-center text-xs muted">
					{loading ? 'Loading emoji…' : 'No matching emoji.'}
				</p>
			{/each}
		</div>
	{:else}
		<p class="mt-2 px-1 eyebrow">Quick</p>
		<div class="mt-1 grid grid-cols-8 gap-0.5">
			{#each POPULAR as char (char)}
				<button
					type="button"
					class="flex size-8 cursor-pointer items-center justify-center rounded-md text-lg transition-colors hover:bg-slate-200/70 dark:hover:bg-slate-800"
					aria-label={char}
					onclick={() => onpick(char)}
				>
					{char}
				</button>
			{/each}
		</div>
		<p class="mt-1.5 px-1 text-[11px] muted">
			Tip: type <span class="kbd">:shortcode</span> in the box
		</p>
	{/if}
</div>

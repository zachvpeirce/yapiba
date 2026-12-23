<!-- A search box with its own clear button: the browser's one is missing in some and hides in others. -->
<script lang="ts">
	import type { HTMLInputAttributes } from 'svelte/elements';

	let {
		value = $bindable(''),
		ref = $bindable(),
		class: wrapper = '',
		inputClass = '',
		...rest
	}: Omit<HTMLInputAttributes, 'class' | 'type' | 'value'> & {
		value?: string;
		ref?: HTMLInputElement;
		class?: string;
		inputClass?: string;
	} = $props();

	function clear() {
		value = '';
		ref?.focus();
	}
</script>

<div class={['relative', wrapper]}>
	<input
		{...rest}
		bind:this={ref}
		bind:value
		type="search"
		class={[
			'w-full field [&::-webkit-search-cancel-button]:appearance-none',
			value && '!pr-9',
			inputClass
		]}
	/>
	{#if value}
		<button
			type="button"
			class="absolute inset-y-0 right-0 flex w-9 cursor-pointer items-center justify-center rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
			aria-label="Clear search"
			title="Clear search"
			onclick={clear}
		>
			<svg
				aria-hidden="true"
				viewBox="0 0 24 24"
				class="size-3.5 fill-none stroke-current stroke-2"
				stroke-linecap="round"
			>
				<path d="M6 6l12 12M18 6L6 18" />
			</svg>
		</button>
	{/if}
</div>

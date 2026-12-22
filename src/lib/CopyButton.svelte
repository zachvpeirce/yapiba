<!-- Subtle one-click copy-to-clipboard button with smooth cross-fade icon transitions and SR feedback. -->
<script lang="ts">
	let {
		value,
		label = 'Copy',
		compact = false,
		class: extra = '',
		onactive
	}: {
		value: string;
		label?: string;
		compact?: boolean;
		class?: string;
		onactive?: (active: boolean) => void;
	} = $props();

	let state = $state<'idle' | 'copied' | 'failed'>('idle');
	let timer: ReturnType<typeof setTimeout> | undefined;

	$effect(() => () => clearTimeout(timer));

	async function copy(event: MouseEvent) {
		event.stopPropagation();
		try {
			await navigator.clipboard.writeText(value);
			state = 'copied';
		} catch {
			state = 'failed';
		}
		onactive?.(true);
		clearTimeout(timer);
		timer = setTimeout(() => {
			state = 'idle';
			onactive?.(false);
		}, 1800);
	}

	const currentLabel = $derived(
		state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label
	);
</script>

<button
	type="button"
	class={[
		compact
			? 'relative inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-slate-500 transition-[background-color,color,transform] duration-150 ease-out before:absolute before:-inset-2 before:content-[""] hover:bg-slate-200/70 hover:text-slate-800 active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100'
			: 'btn-quiet shrink-0',
		state === 'copied' && '!text-emerald-600 dark:!text-emerald-400',
		state === 'failed' && '!text-rose-600 dark:!text-rose-400',
		extra
	]}
	aria-label={currentLabel}
	title={currentLabel}
	onclick={copy}
>
	<span
		class="relative inline-flex size-3.5 shrink-0 items-center justify-center"
		aria-hidden="true"
	>
		<svg
			viewBox="0 0 24 24"
			class={[
				'size-3.5 fill-none stroke-current stroke-2 transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]',
				state === 'idle' ? 'blur-0 scale-100 opacity-100' : 'scale-[0.25] opacity-0 blur-[4px]'
			]}
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<rect x="9" y="9" width="11" height="11" rx="2" />
			<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
		</svg>
		<svg
			viewBox="0 0 24 24"
			class={[
				'absolute inset-0 size-3.5 fill-none stroke-current stroke-2 transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]',
				state === 'copied' ? 'blur-0 scale-100 opacity-100' : 'scale-[0.25] opacity-0 blur-[4px]'
			]}
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M5 13l4 4L19 7" />
		</svg>
		<svg
			viewBox="0 0 24 24"
			class={[
				'absolute inset-0 size-3.5 fill-none stroke-current stroke-2 transition-[opacity,filter,scale] duration-300 ease-[cubic-bezier(0.2,0,0,1)]',
				state === 'failed' ? 'blur-0 scale-100 opacity-100' : 'scale-[0.25] opacity-0 blur-[4px]'
			]}
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path
				d="M12 9v4m0 4h.01M10.3 3.9L1.8 18.5A2 2 0 0 0 3.5 21.5h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"
			/>
		</svg>
	</span>
	{#if !compact}<span>{currentLabel}</span>{/if}
	<span class="sr-only" aria-live="polite">
		{state === 'copied' ? 'Copied to clipboard' : state === 'failed' ? 'Could not copy' : ''}
	</span>
</button>

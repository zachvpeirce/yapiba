<!--
	Accessible toggle switch with WCAG 1.4.11 non-text contrast in both themes,
	extended hit area for touch/mouse ergonomics, and reduced-motion support.
-->
<script lang="ts">
	let {
		checked,
		label,
		disabled = false,
		onchange,
		class: extra = ''
	}: {
		checked: boolean;
		label: string;
		disabled?: boolean;
		onchange: () => void;
		class?: string;
	} = $props();
</script>

<button
	type="button"
	role="switch"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	class={[
		'relative h-5 w-9 shrink-0 cursor-pointer rounded-full transition-colors duration-150 before:absolute before:-inset-2.5 before:content-[""] disabled:cursor-default disabled:opacity-45 motion-reduce:transition-none pointer-coarse:h-6 pointer-coarse:w-11',
		checked
			? 'bg-blue-600 dark:bg-blue-500'
			: 'bg-slate-300/90 ring-1 ring-slate-500/80 ring-inset dark:bg-slate-700/90 dark:ring-slate-400/65',
		extra
	]}
	onclick={onchange}
>
	<span
		aria-hidden="true"
		class={[
			'absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow-xs transition-transform duration-150 ease-out motion-reduce:transition-none pointer-coarse:size-5',
			checked && 'translate-x-4 pointer-coarse:translate-x-5'
		]}
	></span>
</button>

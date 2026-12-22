<script lang="ts">
	import { avatarColor } from '#lib/style.ts';

	let { name, size = 'md' }: { name: string; size?: 'xs' | 'sm' | 'md' | 'lg' } = $props();

	const initials = $derived(
		name
			.split(' ')
			.filter(Boolean)
			.map((part) => part[0])
			.slice(0, 2)
			.join('')
			.toUpperCase() || '?'
	);

	const sizes = {
		xs: 'size-5 rounded text-[9px]',
		sm: 'size-6 rounded-md text-[10px]',
		md: 'size-9 rounded-lg text-xs',
		lg: 'size-11 rounded-xl text-sm'
	};
</script>

<span
	aria-hidden="true"
	class={[
		'flex shrink-0 items-center justify-center font-bold tracking-tight text-white shadow-xs',
		sizes[size],
		avatarColor(name)
	]}
>
	{initials}
</span>

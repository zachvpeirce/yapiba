<script lang="ts">
	import { AVATAR_SIZE, avatarFace, initials } from '#lib/avatar.ts';

	let { name, size = 'md' }: { name: string; size?: 'xs' | 'sm' | 'md' | 'lg' } = $props();

	const face = $derived(avatarFace(name));
	const letters = $derived(initials(name));

	const sizes = {
		xs: { box: 'size-5', corner: 'rounded', tag: '' },
		sm: { box: 'size-6', corner: 'rounded-md', tag: '-right-1.5 -bottom-1.5 h-3 text-[8px]' },
		md: { box: 'size-9', corner: 'rounded-lg', tag: '-right-1 -bottom-1 h-3.5 text-[9px]' },
		lg: { box: 'size-11', corner: 'rounded-xl', tag: '-right-1 -bottom-1 h-4 text-[10px]' }
	};
</script>

<span aria-hidden="true" class={['relative flex shrink-0', sizes[size].box]}>
	<svg
		viewBox="0 0 {AVATAR_SIZE} {AVATAR_SIZE}"
		class={['size-full overflow-hidden shadow-xs', sizes[size].corner]}
	>
		{#if size === 'xs'}
			<!-- Too small for a face: its colour, with the initials on it -->
			<rect width={AVATAR_SIZE} height={AVATAR_SIZE} fill={face.color} />
			<text
				x="50%"
				y="50%"
				dy="0.36em"
				text-anchor="middle"
				font-size="16"
				font-weight="700"
				fill={face.ink}
			>
				{letters}
			</text>
		{:else}
			<rect width={AVATAR_SIZE} height={AVATAR_SIZE} fill={face.background} />
			<rect
				width={AVATAR_SIZE}
				height={AVATAR_SIZE}
				rx={face.round ? AVATAR_SIZE : AVATAR_SIZE / 6}
				transform={face.head}
				fill={face.color}
			/>
			<!-- Nudged up, clear of the initials tag -->
			<g transform="translate(0 -2) {face.features}" fill={face.ink}>
				{#if face.openMouth}
					<path
						d="M15 {19 + face.mouth}c2 1 4 1 6 0"
						fill="none"
						stroke={face.ink}
						stroke-linecap="round"
					/>
				{:else}
					<path d="M13,{19 + face.mouth} a1,0.75 0 0,0 10,0" />
				{/if}
				<rect x={14 - face.eyes} y="14" width="1.5" height="2" rx="1" />
				<rect x={20 + face.eyes} y="14" width="1.5" height="2" rx="1" />
			</g>
		{/if}
	</svg>
	{#if size !== 'xs'}
		<span
			class={[
				'absolute flex items-center rounded bg-slate-900 px-0.5 leading-none font-bold text-white ring-1 ring-white dark:ring-slate-600',
				sizes[size].tag
			]}
		>
			{letters}
		</span>
	{/if}
</span>

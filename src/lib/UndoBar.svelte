<!--
	Shared pausable Undo banner: floats bottom-left/top-center in the shell, or docks inline inside
	a top-layer <dialog> (like TaskPanel). Pauses its countdown on hover or keyboard focus.
-->
<script lang="ts">
	import { dismissUndo, pauseUndo, resumeUndo, undo } from '#lib/undo.svelte.ts';

	let { variant = 'floating' }: { variant?: 'floating' | 'inline' } = $props();
</script>

{#if undo.offer}
	{@const offer = undo.offer}
	{#key offer.id}
		<div
			role="status"
			onmouseenter={pauseUndo}
			onmouseleave={resumeUndo}
			onfocusin={pauseUndo}
			onfocusout={resumeUndo}
			class={[
				'relative flex items-center gap-2 overflow-hidden bg-slate-900 text-xs font-semibold text-white',
				variant === 'floating'
					? 'anim-toast-in pointer-events-auto max-w-full rounded-xl py-1.5 pr-1.5 pl-3 shadow-xl ring-1 ring-white/10'
					: 'border-t border-hairline px-4 py-2'
			]}
		>
			{#if offer.tone === 'done'}
				<span
					aria-hidden="true"
					class="flex size-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400"
				>
					<svg
						viewBox="0 0 16 16"
						class="size-3 fill-none stroke-current stroke-[2.2]"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M3.5 8.5 6.5 11.5 12.5 4.5" />
					</svg>
				</span>
			{/if}
			<span class={[variant === 'inline' && 'mr-auto', 'truncate']}>{offer.label}</span>
			<button
				type="button"
				class="btn-primary !min-h-7 shrink-0 pointer-coarse:!min-h-10"
				onclick={() => {
					offer.run();
					dismissUndo();
				}}
			>
				Undo
			</button>
			<button
				type="button"
				class="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-white/10 hover:text-white pointer-coarse:size-10"
				aria-label="Dismiss"
				title="Dismiss"
				onclick={dismissUndo}
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 16 16"
					class="size-3.5 fill-none stroke-current stroke-2"
					stroke-linecap="round"
				>
					<path d="M4 4l8 8M12 4l-8 8" />
				</svg>
			</button>
			<span
				aria-hidden="true"
				style:--undo-duration="{offer.durationMs}ms"
				style:animation-play-state={undo.paused ? 'paused' : 'running'}
				class={[
					'anim-undo-drain pointer-events-none absolute inset-x-0 bottom-0 h-[2px]',
					offer.tone === 'done' ? 'bg-emerald-400/80' : 'bg-blue-400/80'
				]}
			></span>
		</div>
	{/key}
{/if}

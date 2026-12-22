<!--
	Standardized structured card container for Profiles, Settings, and future Automation Rules.
	Supports optional right-aligned actions, subtitle, count badge, and collapsible disclosure.
-->
<script lang="ts">
	import type { Snippet } from 'svelte';

	let {
		title,
		subtitle,
		badge,
		headingLevel = 'h2',
		collapsible = false,
		open = $bindable(true),
		actions,
		children,
		class: extra = ''
	}: {
		title: string;
		subtitle?: string;
		badge?: string | number;
		headingLevel?: 'h2' | 'h3' | 'h4';
		collapsible?: boolean;
		open?: boolean;
		actions?: Snippet;
		children: Snippet;
		class?: string;
	} = $props();
</script>

<section class={['overflow-hidden card', extra]}>
	<div class="flex items-center gap-2 px-3.5 py-2.5">
		{#if collapsible}
			<div class="min-w-0 flex-1">
				<svelte:element this={headingLevel} class="min-w-0">
					<button
						type="button"
						class="flex w-full min-w-0 cursor-pointer items-center gap-2 text-left pointer-coarse:min-h-10"
						aria-expanded={open}
						onclick={() => (open = !open)}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							class={[
								'size-3.5 shrink-0 fill-none stroke-current stroke-2 text-slate-400 transition-transform motion-reduce:transition-none',
								open && 'rotate-90'
							]}
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M9 6l6 6-6 6" />
						</svg>
						<span class="truncate eyebrow">{title}</span>
						{#if badge !== undefined && badge !== ''}
							<span class="chip bg-slate-500/10 text-slate-600 tabular-nums dark:text-slate-300">
								{badge}
							</span>
						{/if}
					</button>
				</svelte:element>
				{#if subtitle}
					<p class="mt-0.5 pl-5.5 text-xs muted">{subtitle}</p>
				{/if}
			</div>
		{:else}
			<div class="min-w-0 flex-1">
				<div class="flex items-center gap-2">
					<svelte:element this={headingLevel} class="truncate eyebrow">{title}</svelte:element>
					{#if badge !== undefined && badge !== ''}
						<span class="chip bg-slate-500/10 text-slate-600 tabular-nums dark:text-slate-300">
							{badge}
						</span>
					{/if}
				</div>
				{#if subtitle}
					<p class="mt-0.5 text-xs muted">{subtitle}</p>
				{/if}
			</div>
		{/if}
		{#if actions}
			<div class="flex shrink-0 items-center gap-1">
				{@render actions()}
			</div>
		{/if}
	</div>
	{#if open}
		<div class="border-t border-hairline px-3.5 py-3">
			{@render children()}
		</div>
	{/if}
</section>

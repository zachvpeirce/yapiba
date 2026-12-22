<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { SETTINGS_SECTIONS } from '#lib/settings.ts';
	import { signOut } from '#lib/signin.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import { formatBuildLabel, formatBuildTooltip } from '#lib/version.ts';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const build = $derived(data.build);
	const buildLabel = $derived(build ? formatBuildLabel(build) : '');
	const buildTooltip = $derived(build ? formatBuildTooltip(build) : '');

	let navEl = $state<HTMLElement>();

	$effect(() => {
		void page.url.pathname;
		queueMicrotask(() => {
			navEl?.querySelector<HTMLElement>('a[aria-current="page"]')?.scrollIntoView({
				inline: 'center',
				block: 'nearest'
			});
		});
	});

	const visibleSections = $derived(
		SETTINGS_SECTIONS.filter((s) => !('sampleOnly' in s && s.sampleOnly) || sync.sample)
	);

	const META: Record<string, { desc: string; icon: string }> = {
		'/settings/setup': {
			desc: 'First-run steps',
			icon: 'M4 6l1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M12 6h8M12 12h8M12 18h8'
		},
		'/settings/general': {
			desc: 'Time zone, start screen & counts',
			icon: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2'
		},
		'/settings/security': {
			desc: 'Sign out everywhere',
			icon: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3'
		},
		'/settings/channels': {
			desc: 'Message source & channel switches',
			icon: 'M4 5h16v11H9l-5 4z'
		},
		'/settings/contacts': {
			desc: 'Google sync & tiers',
			icon: 'M4 12a8 8 0 0 1 13.7-5.6L20 9M20 4v5h-5M20 12a8 8 0 0 1-13.7 5.6L4 15M4 20v-5h5'
		},
		'/settings/notifications': {
			desc: 'Sound, browser & tab title alerts',
			icon: 'M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0'
		},
		'/settings/rules': {
			desc: 'YAML automations & schedules',
			icon: 'M13 2L4 14h7l-1 8 9-12h-7l1-8z'
		},
		'/settings/agents': {
			desc: 'Local agents, endpoints & MCP',
			icon: 'M12 3l2.5 5 5.5.8-4 3.9.9 5.5L12 15.6 7.1 18.2l.9-5.5-4-3.9 5.5-.8z'
		}
	};
</script>

<div
	class="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain lg:flex-row lg:overflow-hidden"
>
	<!-- A clean header + tabs on phones; structured settings rail on wide screens. -->
	<aside
		class="max-w-full min-w-0 shrink-0 border-b border-hairline surface-panel lg:flex lg:w-64 lg:flex-col lg:border-r lg:border-b-0"
	>
		<div class="flex items-center justify-between px-4 pt-3 pb-2 lg:px-4 lg:pt-4">
			<div class="min-w-0">
				<div class="flex items-center gap-2">
					<h1 class="text-base font-extrabold tracking-tight">Settings</h1>
					{#if build}
						<span
							class="code-inline tabular-nums lg:hidden"
							title={buildTooltip}
							aria-label={`Version ${build.version}`}
						>
							{buildLabel}
						</span>
					{/if}
				</div>
				<p class="hidden text-xs muted lg:block">Connections & automation</p>
			</div>
			{#if page.data.user && !page.data.user.local}
				<button class="btn-quiet shrink-0 lg:hidden" onclick={signOut}>Sign out</button>
			{/if}
		</div>
		<nav
			bind:this={navEl}
			aria-label="Settings"
			class="flex items-center gap-1.5 overflow-x-auto [mask-image:linear-gradient(to_right,black_calc(100%-1.5rem),transparent)] px-3 pb-2.5 lg:flex-1 lg:flex-col lg:items-stretch lg:gap-1 lg:overflow-y-auto lg:[mask-image:none] lg:px-2.5 lg:py-2"
		>
			{#each visibleSections as section (section.href)}
				{@const current = page.url.pathname.startsWith(resolve(section.href))}
				{@const meta = META[section.href]}
				<a
					href={resolve(section.href)}
					aria-current={current ? 'page' : undefined}
					class={[
						'flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-xs font-semibold transition-colors motion-reduce:transition-none pointer-coarse:min-h-11',
						current
							? 'bg-blue-600 text-white shadow-xs'
							: 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/80 dark:hover:text-white'
					]}
				>
					{#if meta}
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							class="size-4 shrink-0 fill-none stroke-current stroke-2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d={meta.icon} />
						</svg>
					{/if}
					<span class="min-w-0">
						<span class="block">{section.label}</span>
						{#if meta}
							<span
								class={[
									'hidden text-[11px] font-normal lg:block',
									current ? 'text-white/80' : 'muted'
								]}
							>
								{meta.desc}
							</span>
						{/if}
					</span>
				</a>
			{/each}
		</nav>
		{#if build}
			<div class="hidden border-t border-hairline px-4 py-3 lg:block" title={buildTooltip}>
				<div class="flex items-center justify-between gap-2">
					<span class="eyebrow">Version</span>
					<span class="code-inline font-semibold tabular-nums">{build.tag}</span>
				</div>
				{#if build.commit || build.dev}
					<div class="mt-1.5 flex items-center justify-between gap-2 text-[11px] muted">
						<span>{build.dev ? 'Development' : 'Build'}</span>
						{#if build.commit}
							<span class="font-mono tabular-nums">{build.commit}</span>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</aside>

	<main class="min-w-0 flex-1 p-4 lg:overflow-y-auto lg:p-6">
		{@render children()}
	</main>
</div>

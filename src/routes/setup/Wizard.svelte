<!-- First-run setup: what is done, what is next, and the screen that does each. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import MessageSource from '#lib/MessageSource.svelte';
	import type { SubmitFunction } from '$app/forms';
	import type { ShownStep } from '#lib/server/setup/index.ts';

	let {
		steps,
		practice,
		here = false
	}: { steps: ShownStep[]; practice: boolean; here?: boolean } = $props();

	const ABOUT: Record<string, string> = {
		account: 'You are signed in. This install is yours.',
		general: 'Your time zone, and the country your phone numbers are from.',
		messages:
			'Choose where your chats come from, then connect it. Sending stays off until you switch it on.',
		contacts: 'Bring in the people you know, or add them as you go.',
		automations: 'Rules that do routine things, and a model to help with them. Skip if unsure.',
		notifications: 'Hear about new messages when Yapiba is closed.'
	};

	// What is needed comes first; then the extras.
	const current = $derived(
		steps.find((step) => !step.done && !step.optional) ?? steps.find((step) => !step.done)
	);
	const ready = $derived(steps.every((step) => step.done || step.optional));
	const device = Intl.DateTimeFormat().resolvedOptions().timeZone;

	// The form belongs to General: without this, saving there would take you there.
	const stay: SubmitFunction = () => () => invalidateAll();

	// The hrefs come from the server as words, so they are not typed routes.
	const to = (href: string) => resolve(href as '/settings/general');
</script>

<section class="w-full max-w-2xl space-y-4">
	<div class="flex items-start gap-3.5">
		<!-- The artwork has no background of its own, so it swaps with the theme. -->
		<img src="/logo.svg" alt="" aria-hidden="true" class="size-16 shrink-0 dark:hidden" />
		<img
			src="/logo-inverted.svg"
			alt=""
			aria-hidden="true"
			class="hidden size-16 shrink-0 dark:block"
		/>
		<div>
			<h2 class="text-lg font-extrabold tracking-tight">Set up Yapiba</h2>
			<p class="mt-1 text-xs leading-relaxed muted">
				Do these in any order.{#if !here}
					You can come back any time from Settings, Setup.{/if}
			</p>
			{#if practice}
				<p class="mt-2 text-xs font-semibold text-amber-700 dark:text-amber-300">
					This is practice data, so nothing here connects to your real messages.
				</p>
			{/if}
		</div>
	</div>

	<ol class="space-y-2">
		{#each steps as step, index (step.id)}
			{@const next = step === current}
			<li
				aria-current={next ? 'step' : undefined}
				class={['flex gap-3 card p-3.5', next && 'border-blue-500!']}
			>
				<span
					aria-hidden="true"
					class={[
						'flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-bold tabular-nums',
						step.done
							? 'bg-emerald-600 text-white'
							: next
								? 'bg-blue-600 text-white'
								: 'bg-slate-500/15 muted'
					]}
				>
					{step.done ? '✓' : index + 1}
				</span>
				<div class="min-w-0 flex-1">
					<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
						<h3 class="text-sm font-bold">{step.title}</h3>
						{#if step.done}
							<span class="chip bg-emerald-500/12 text-emerald-700 dark:text-emerald-300">
								Done
							</span>
						{:else if step.optional}
							<span class="chip bg-slate-500/10 muted">Optional</span>
						{:else}
							<span class="sr-only">Not done yet</span>
						{/if}
					</div>
					{#if ABOUT[step.id]}
						<p class="mt-0.5 text-xs leading-relaxed muted">{ABOUT[step.id]}</p>
					{/if}
					{#if step.id === 'messages'}
						<div class="mt-2"><MessageSource onSwitch={invalidateAll} /></div>
					{/if}
					{#if step.href || step.also}
						<div class="mt-2 flex flex-wrap gap-2">
							{#if step.id === 'general' && !step.done}
								<form
									method="post"
									action="{resolve('/settings/general')}?/save"
									use:enhance={stay}
								>
									<input type="hidden" name="timeZone" value={device} />
									<button class={next ? 'btn-primary' : 'btn'}>
										Use {device.replaceAll('_', ' ')}
									</button>
								</form>
							{/if}
							{#if step.href}
								<a
									class={next && step.id !== 'general' ? 'btn-primary' : 'btn'}
									href={to(step.href)}
								>
									{step.done
										? `Change ${step.title.toLowerCase()}`
										: `Set up ${step.title.toLowerCase()}`}
								</a>
							{/if}
							{#if step.also}
								<a class="btn" href={to(step.also.href)}>{step.also.title}</a>
							{/if}
						</div>
					{/if}
				</div>
			</li>
		{/each}
	</ol>

	{#if ready}
		<div class="flex flex-wrap items-center gap-3 card p-3.5">
			<p class="min-w-0 flex-1 text-sm font-bold">You're ready.</p>
			<a class="btn-primary" href={resolve('/messages')}>Open Messages</a>
		</div>
	{:else}
		<a class="btn-quiet" href={resolve('/tasks')}>Finish later</a>
	{/if}
</section>

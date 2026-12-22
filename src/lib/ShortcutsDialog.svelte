<!-- Compact keyboard shortcuts and visual legend reference dialog (opened via ? or Command Palette). -->
<script lang="ts">
	import StatusMark, { STATUS, type Status } from '#lib/StatusMark.svelte';
	import { DUE, TYPE, TYPE_CHIP } from '#lib/style.ts';
	import type { TaskType } from '#lib/types.ts';

	let { open = $bindable(false) }: { open: boolean } = $props();

	let dialog = $state<HTMLDialogElement>();

	$effect(() => {
		if (open) {
			dialog?.showModal();
		} else if (dialog?.open) {
			dialog.close();
		}
	});

	const shortcuts = [
		{ keys: ['⌘K'], desc: 'Quick jump to people, tasks, or capture' },
		{ keys: ['N'], desc: 'New task (on the Tasks page)' },
		{ keys: ['E', 'S', 'X'], desc: 'Done, snooze or won’t do the focused task' },
		{ keys: ['J', 'K'], desc: 'Move down / up in Messages or People' },
		{ keys: ['⌘↵'], desc: 'Save note, description, or quick task' },
		{ keys: [':emoji'], desc: 'Insert emoji by shortcode in replies' },
		{ keys: ['Esc'], desc: 'Step back, clear selection, or close panel' },
		{ keys: ['?'], desc: 'Open this shortcuts and symbols guide' }
	];

	const statusKeys: Status[] = ['unread', 'unanswered', 'scheduled', 'drafted', 'suggested'];
	const taskTypes: TaskType[] = ['reply', 'follow-up', 'reach-out', 'identity', 'own', 'proposal'];
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	bind:this={dialog}
	onclose={() => (open = false)}
	onclick={(e) => e.target === dialog && (open = false)}
	aria-label="Shortcuts and symbols"
	class="m-auto w-[calc(100%-1.5rem)] max-w-lg overflow-hidden card p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 backdrop:backdrop-blur-[2px] dark:text-slate-100"
>
	<header class="flex items-center justify-between border-b border-hairline px-4 py-3">
		<h2 class="text-sm font-extrabold tracking-tight">Shortcuts & symbols</h2>
		<button
			type="button"
			class="btn-quiet !min-h-7 !px-2"
			aria-label="Close"
			onclick={() => (open = false)}
		>
			<span>Close</span>
			<svg
				aria-hidden="true"
				viewBox="0 0 16 16"
				class="size-3.5 fill-none stroke-current stroke-2"
				stroke-linecap="round"
			>
				<path d="M4 4l8 8M12 4l-8 8" />
			</svg>
		</button>
	</header>

	<div class="max-h-[75vh] space-y-4 overflow-y-auto p-4">
		<section>
			<h3 class="eyebrow">Keyboard shortcuts</h3>
			<ul class="mt-2 divide-y divide-slate-200/70 card-subtle dark:divide-slate-800/80">
				{#each shortcuts as s (s.desc)}
					<li class="flex items-center justify-between gap-3 px-3 py-2 text-xs">
						<span>{s.desc}</span>
						<span class="flex shrink-0 items-center gap-1">
							{#each s.keys as k (k)}
								<kbd class="kbd">{k}</kbd>
							{/each}
						</span>
					</li>
				{/each}
			</ul>
		</section>

		<section>
			<h3 class="eyebrow">Message marks</h3>
			<ul class="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
				{#each statusKeys as key (key)}
					<li class="flex items-center gap-2 card-subtle px-2.5 py-2 text-xs">
						<StatusMark status={key} decorative />
						<span class="font-medium">{STATUS[key].label}</span>
					</li>
				{/each}
			</ul>
		</section>

		<section>
			<h3 class="eyebrow">Task colours · due date</h3>
			<ul class="mt-2 flex flex-wrap gap-1.5">
				{#each Object.values(DUE) as due (due.label)}
					<li class="chip {due.chip}">
						<span aria-hidden="true" class="size-1.5 rounded-full {due.dot}"></span>
						{due.label}
					</li>
				{/each}
			</ul>
		</section>

		<section>
			<h3 class="eyebrow">Task types</h3>
			<ul class="mt-2 flex flex-wrap gap-1.5">
				{#each taskTypes as type (type)}
					<li class="chip {TYPE_CHIP}">{TYPE[type]}</li>
				{/each}
			</ul>
		</section>
	</div>
</dialog>

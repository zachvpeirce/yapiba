<!-- A task about one person, without leaving their chat or profile. -->
<script lang="ts">
	import { onDestroy } from 'svelte';
	import { wakeText, snoozeTime, type Snooze } from '#lib/rules.ts';
	import { addTask, setTaskArchived } from '#lib/store.svelte.ts';
	import type { Priority } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		personId,
		conversationId,
		open = $bindable(false),
		hideTrigger = false
	}: {
		personId: string;
		conversationId?: string;
		/** Allow a parent header button to control the expanded inline composer. */
		open?: boolean;
		hideTrigger?: boolean;
	} = $props();

	let title = $state('');
	let description = $state('');
	let remind = $state<Snooze | ''>('');
	let priority = $state<Priority>('Medium');
	let added = $state('');
	let addedTimer: ReturnType<typeof setTimeout> | undefined;
	onDestroy(() => clearTimeout(addedTimer));

	function add(event: SubmitEvent) {
		event.preventDefault();
		const trimmed = title.trim();
		if (!trimmed) return;
		const when = remind || undefined;
		const id = addTask(trimmed, {
			reason: description.trim() || undefined,
			personId,
			conversationId,
			priority,
			remind: when
		});
		offerUndo(`Task added: ${trimmed}`, () => setTaskArchived(id, true));
		added = when
			? `Added, snoozed until ${wakeText(snoozeTime(when, new Date()))}.`
			: 'Added to Tasks.';
		clearTimeout(addedTimer);
		addedTimer = setTimeout(() => (added = ''), 4000);
		title = '';
		description = '';
		remind = '';
		priority = 'Medium';
		open = false;
	}

	function formKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.stopPropagation();
			open = false;
		}
	}
</script>

{#if open}
	<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
	<form class="anim-popover space-y-2 card-subtle p-2.5" onsubmit={add} onkeydown={formKeydown}>
		<!-- svelte-ignore a11y_autofocus -->
		<input
			bind:value={title}
			class="w-full field !py-1.5 font-semibold"
			maxlength="500"
			aria-label="Task title"
			placeholder="Task title…"
			autofocus
		/>
		<textarea
			bind:value={description}
			rows="2"
			maxlength="2000"
			class="field-sizing-content max-h-24 w-full resize-none field !py-1 text-xs leading-relaxed"
			aria-label="Description"
			placeholder="Description or links (optional)…"
			onkeydown={(e) => {
				if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && title.trim()) {
					e.preventDefault();
					e.currentTarget.form?.requestSubmit();
				}
			}}></textarea>
		<div class="flex flex-wrap items-center gap-1.5">
			<select bind:value={remind} class="field !py-1 text-xs" aria-label="Remind me">
				<option value="">Now</option>
				<option value="later">Later today</option>
				<option value="tomorrow">Tomorrow</option>
				<option value="next-week">Next week</option>
			</select>
			<select bind:value={priority} class="field !py-1 text-xs" aria-label="Priority">
				<option value="High">High</option>
				<option value="Medium">Medium</option>
				<option value="Low">Low</option>
			</select>
			<div class="ml-auto flex items-center gap-1">
				<button
					type="button"
					class="btn-quiet min-h-7 px-2 pointer-coarse:min-h-10"
					onclick={() => (open = false)}
				>
					Cancel
				</button>
				<button class="btn-primary min-h-7 px-2.5 pointer-coarse:min-h-10" disabled={!title.trim()}>
					Add task
				</button>
			</div>
		</div>
	</form>
{:else if !hideTrigger}
	<div class="flex flex-wrap items-center gap-2">
		<button class="btn" onclick={() => ((open = true), (added = ''))}>+ Task</button>
		{#if added}
			<span class="text-xs muted" role="status">{added}</span>
		{/if}
	</div>
{:else if added}
	<p class="text-xs muted" role="status">{added}</p>
{/if}

<!--
	Snooze and "won't do", shown on a card or row under the pointer or keyboard focus. Touch
	screens swipe the list, or open the task.
-->
<script lang="ts">
	import { finishTask, snoozeTask, wakeTask } from '#lib/taskActions.ts';
	import type { Task } from '#lib/types.ts';

	let { task, snoozed }: { task: Task; snoozed: boolean } = $props();
</script>

<div
	class="pointer-events-none absolute right-1.5 bottom-1.5 flex gap-1 rounded-md border border-hairline surface-panel p-0.5 opacity-0 shadow-sm transition-opacity group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 pointer-coarse:hidden"
>
	<button
		type="button"
		class="btn-quiet !min-h-6 !px-1.5 text-[11px]"
		title={snoozed ? 'Wake now (S)' : 'Snooze until tomorrow (S)'}
		onclick={() => (snoozed ? wakeTask(task.id) : snoozeTask(task.id, 'tomorrow'))}
	>
		{snoozed ? 'Wake' : 'Tomorrow'}
	</button>
	<button
		type="button"
		class="btn-quiet !min-h-6 !px-1.5 text-[11px]"
		title="Won’t do (X)"
		onclick={() => finishTask(task.id, 'wont-do')}
	>
		Won’t do
	</button>
</div>

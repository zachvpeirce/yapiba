<!-- The circle on a card or row: one tap marks the task done, or reopens a closed one. -->
<script lang="ts">
	import { isClosed } from '#lib/rules.ts';
	import { finishTask, reopenTask } from '#lib/taskActions.ts';
	import type { Task } from '#lib/types.ts';

	let { task, ondone }: { task: Task; ondone?: () => void } = $props();
	const closed = $derived(isClosed(task));
	const label = $derived(closed ? `Reopen “${task.title}”` : `Mark “${task.title}” done`);
</script>

<button
	type="button"
	class={[
		'group/check relative flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 transition-colors before:absolute before:-inset-2 before:content-[""] pointer-coarse:before:-inset-3',
		task.status === 'done'
			? 'border-emerald-500 bg-emerald-500 text-white'
			: task.status === 'wont-do'
				? 'border-slate-400 bg-slate-400 text-white'
				: 'border-slate-400/70 text-transparent hover:border-emerald-500 hover:bg-emerald-500/12 hover:text-emerald-600 dark:border-slate-500 dark:hover:text-emerald-400'
	]}
	title={closed ? 'Reopen' : 'Mark done'}
	aria-label={label}
	onclick={() => {
		if (closed) reopenTask(task.id);
		else {
			finishTask(task.id, 'done');
			ondone?.();
		}
	}}
>
	<svg
		aria-hidden="true"
		viewBox="0 0 16 16"
		class="size-3 fill-none stroke-current stroke-[2.6]"
		stroke-linecap="round"
		stroke-linejoin="round"
	>
		<path
			d={task.status === 'wont-do' ? 'M4.5 4.5l7 7M11.5 4.5l-7 7' : 'M3.5 8.5 6.5 11.5 12.5 4.5'}
		/>
	</svg>
</button>

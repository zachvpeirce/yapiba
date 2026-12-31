<!-- The star that says where replies go. -->
<script lang="ts">
	let { chosen, label, onclick }: { chosen: boolean; label: string; onclick: () => void } =
		$props();
</script>

<button
	type="button"
	class={[
		'btn-quiet w-8 shrink-0 !px-0 text-base pointer-coarse:w-11',
		chosen && '!text-blue-600 dark:!text-blue-400'
	]}
	aria-pressed={chosen}
	aria-label={label}
	title={chosen ? 'Replies go here' : 'Send replies here'}
	{onclick}
>
	{chosen ? '★' : '☆'}
</button>

<!-- A birthday as three boxes, since the year is often not known. -->
<script lang="ts">
	import type { BirthdayParts } from '#lib/people.ts';

	let { parts = $bindable(), onchange }: { parts: BirthdayParts; onchange?: () => void } = $props();

	const months = Array.from({ length: 12 }, (_, i) =>
		new Date(2000, i, 1).toLocaleDateString(undefined, { month: 'long' })
	);
</script>

<div
	class="grid grid-cols-[minmax(0,1.6fr)_minmax(0,0.8fr)_minmax(0,1fr)] gap-1.5"
	role="group"
	aria-label="Birthday"
>
	<select bind:value={parts.month} {onchange} class="min-w-0 field !py-1" aria-label="Month">
		<option value={0}>Month</option>
		{#each months as name, index (name)}
			<option value={index + 1}>{name}</option>
		{/each}
	</select>
	<input
		bind:value={parts.day}
		{onchange}
		type="number"
		min="1"
		max="31"
		class="min-w-0 [appearance:textfield] field !px-2 !py-1 [&::-webkit-inner-spin-button]:hidden"
		aria-label="Day"
		placeholder="Day"
	/>
	<input
		bind:value={parts.year}
		{onchange}
		type="number"
		min="1900"
		max="2100"
		class="min-w-0 [appearance:textfield] field !px-2 !py-1 [&::-webkit-inner-spin-button]:hidden"
		aria-label="Year (optional)"
		placeholder="Year"
	/>
</div>

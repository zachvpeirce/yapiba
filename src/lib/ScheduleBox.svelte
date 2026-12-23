<!-- Picking when. The real time, a few minutes either side, shows once you confirm. -->
<script lang="ts">
	import { openCalendar } from '#lib/datePicker.ts';
	import { general, timeZone } from '#lib/general.ts';
	import { fromHomeInput, schedulePresets } from '#lib/rules.ts';

	let {
		confirm,
		busy = false,
		onpick,
		onclose
	}: {
		confirm: string;
		busy?: boolean;
		onpick: (at: Date) => void;
		onclose: () => void;
	} = $props();

	const presets = schedulePresets(new Date());
	const zone = timeZone().replaceAll('_', ' ');

	let value = $state('');
	const at = $derived(fromHomeInput(value));
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div
	class="anim-popover mt-2 card p-2 text-left"
	role="group"
	aria-label="Send later"
	onkeydown={(e) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			onclose();
		}
	}}
	{@attach (box) => box.scrollIntoView({ block: 'nearest' })}
>
	<div class="flex flex-wrap items-center gap-1.5">
		{#each presets as preset (preset.hours)}
			<button
				type="button"
				class="toggle tabular-nums"
				title="+{preset.hours} hours"
				aria-pressed={value === preset.value}
				onclick={() => (value = preset.value)}
			>
				{preset.label}
			</button>
		{/each}
		<input
			bind:value
			type="datetime-local"
			onclick={openCalendar}
			class="min-w-56 flex-1 field"
			aria-label="Date and time, {zone} time"
		/>
	</div>
	<div class="mt-2 flex flex-wrap items-center justify-end gap-1.5">
		<p class="mr-auto text-xs muted">
			Time zone: {zone}. {general().scheduleJitter
				? 'Goes a few minutes either side.'
				: 'Goes at exactly this time.'}
		</p>
		<button type="button" class="btn-quiet" onclick={onclose}>Close</button>
		<button type="button" class="btn-primary" disabled={!at || busy} onclick={() => onpick(at!)}>
			{confirm}
		</button>
	</div>
</div>

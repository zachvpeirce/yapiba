<!--
	A thin line in the page, like the trouble notice: this device is somewhere the clocks differ from
	the zone in Settings. Nothing changes until the owner says so.
-->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { clock } from '#lib/clock.svelte.ts';
	import { timeZone } from '#lib/general.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';
	import { zoneCity, zoneNotice } from '#lib/zoneNotice.ts';
	import type { SubmitFunction } from '$app/forms';

	const KEY = 'yap:kept-zone';

	let kept = $state(localStorage.getItem(KEY));
	let saving = $state(false);
	let failed = $state(false);

	// Read again each minute and on coming back to the tab: a laptop moves while it stays open.
	const device = $derived.by(() => {
		void clock.now;
		return Intl.DateTimeFormat().resolvedOptions().timeZone;
	});
	const setting = $derived(timeZone());
	const notice = $derived(zoneNotice(device, setting, kept, clock.now));

	function remember(zone: string | null) {
		kept = zone;
		if (zone) localStorage.setItem(KEY, zone);
		else localStorage.removeItem(KEY);
	}
	$effect(() => {
		if (notice.kept !== kept) remember(notice.kept);
	});

	let form = $state<HTMLFormElement>();
	let field = $state<HTMLInputElement>();
	let undoTo: string | undefined;

	function change(zone: string, back?: string) {
		if (!form || !field) return;
		field.value = zone;
		undoTo = back;
		form.requestSubmit();
	}

	const save: SubmitFunction = () => {
		saving = true;
		failed = false;
		const back = undoTo;
		return async ({ result }) => {
			if (result.type === 'success') {
				await invalidateAll();
				// Dates that depend on the minute clock are worked out again at once.
				clock.now = new Date();
				if (back) offerUndo(`Now using ${zoneCity(timeZone())} time.`, () => change(back));
			} else failed = true;
			saving = false;
		};
	};

	function keep() {
		remember(device);
		offerUndo(`Keeping ${zoneCity(setting)} time.`, () => remember(null));
	}
</script>

<form
	method="post"
	action={`${resolve('/settings/general')}?/save`}
	use:enhance={save}
	bind:this={form}
	hidden
>
	<input type="hidden" name="timeZone" bind:this={field} />
</form>

{#if notice.show}
	<div
		role="status"
		class="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-blue-500/25 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-900 dark:bg-blue-950 dark:text-blue-100"
	>
		<p>
			{#if failed}
				The time zone was not changed. Please try again.
			{:else}
				This device is on {zoneCity(device)} time. Yapiba is using {zoneCity(setting)}.
			{/if}
		</p>
		<div class="ml-auto flex gap-1.5">
			<button
				type="button"
				class="btn btn-primary"
				disabled={saving}
				onclick={() => change(device, setting)}
			>
				Switch to {zoneCity(device)}
			</button>
			<button type="button" class="btn" disabled={saving} onclick={keep}>
				Keep {zoneCity(setting)}
			</button>
		</div>
	</div>
{/if}

<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { callingCode, DIALLING_COUNTRIES } from '#lib/dialling.ts';
	import { defaultGeneral } from '#lib/general.ts';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import type { SubmitFunction } from '$app/forms';
	import type { PageProps } from './$types';

	let { form }: PageProps = $props();

	const settings = $derived(page.data.general ?? defaultGeneral());

	const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
	const zones = $derived(
		[...new Set([...Intl.supportedValuesOf('timeZone'), 'UTC', settings.timeZone, device])].sort()
	);
	const names = new Intl.DisplayNames(undefined, { type: 'region' });
	const countries = DIALLING_COUNTRIES.map((code) => ({
		code,
		label: `${names.of(code) ?? code} (+${callingCode(code)})`
	})).sort((a, b) => a.label.localeCompare(b.label));

	const RESTORED = [
		['people', 'People'],
		['tasks', 'Tasks'],
		['linkedChats', 'Linked chats'],
		['rules', 'Rules'],
		['providers', 'Model endpoints'],
		['agents', 'Local agents']
	] as const;

	let chosenFile = $state(false);
	let saving = $state(false);
	const save: SubmitFunction = () => {
		saving = true;
		return async ({ update }) => {
			await update({ reset: false });
			saving = false;
		};
	};

	/** Sends one setting by itself. */
	let single = $state<HTMLFormElement>();
	function set(name: string, value: string) {
		if (!single) return;
		const input = single.elements.item(0) as HTMLInputElement;
		input.name = name;
		input.value = value;
		single.requestSubmit();
	}
</script>

<form method="post" action="?/save" use:enhance={save} bind:this={single} hidden>
	<input type="hidden" />
</form>

<section class="max-w-2xl space-y-4">
	<div>
		<h2 class="text-lg font-extrabold tracking-tight">General</h2>
		<p class="mt-1 text-xs leading-relaxed muted">
			How Yapiba reads dates and numbers, and how the app behaves. Changes save as you make them.
		</p>
	</div>

	{#if form?.problem}
		<p role="alert" class="text-xs font-semibold text-rose-600 dark:text-rose-400">
			{form.problem}
		</p>
	{/if}

	<SectionCard title="Time and place">
		<div class="space-y-4">
			<div class="space-y-1.5">
				<label class="block text-xs font-bold" for="time-zone">Time zone</label>
				<select
					id="time-zone"
					class="w-full field"
					value={settings.timeZone}
					disabled={saving}
					onchange={(e) => set('timeZone', e.currentTarget.value)}
				>
					{#each zones as zone (zone)}
						<option value={zone}>{zone.replaceAll('_', ' ')}</option>
					{/each}
				</select>
				<p class="text-xs muted">
					Used for every date, snooze, scheduled time, quiet hours and automation schedule. If a
					device is in another zone, you are asked whether to switch.
				</p>
				{#if device !== settings.timeZone}
					<button
						type="button"
						class="btn"
						disabled={saving}
						onclick={() => set('timeZone', device)}
					>
						Use this device’s zone ({device.replaceAll('_', ' ')})
					</button>
				{/if}
			</div>
			<div class="space-y-1.5">
				<label class="block text-xs font-bold" for="country">Phone country</label>
				<select
					id="country"
					class="w-full field"
					value={settings.phoneCountry ?? ''}
					disabled={saving}
					onchange={(e) => set('phoneCountry', e.currentTarget.value)}
				>
					<option value="">Not set</option>
					{#each countries as country (country.code)}
						<option value={country.code}>{country.label}</option>
					{/each}
				</select>
				<p class="text-xs muted">For numbers written without a country code.</p>
			</div>
		</div>
	</SectionCard>

	<SectionCard title="Screens">
		<div class="space-y-4">
			<div class="flex items-center justify-between gap-3">
				<label class="text-xs font-bold" for="start-screen">Open the app on</label>
				<select
					id="start-screen"
					class="field"
					value={settings.startScreen}
					disabled={saving}
					onchange={(e) => set('startScreen', e.currentTarget.value)}
				>
					<option value="tasks">Tasks</option>
					<option value="messages">Messages</option>
				</select>
			</div>
			<div class="flex items-center justify-between gap-3">
				<div>
					<p class="text-xs font-bold">Calm counts</p>
					<p class="text-xs muted">
						No totals on the Messages and People lists, except while searching or filtering.
					</p>
				</div>
				<Switch
					label="Calm counts"
					checked={settings.calmCounts}
					disabled={saving}
					onchange={() => set('calmCounts', String(!settings.calmCounts))}
				/>
			</div>
		</div>
	</SectionCard>

	<SectionCard title="Read status">
		<div class="flex items-center justify-between gap-3">
			<div>
				<p class="text-xs font-bold">Sync read status</p>
				<p class="text-xs muted">
					Chats you read or mark here are marked the same way in Beeper or Matrix. People may see
					that you’ve read their message. Works while sending is switched on.
				</p>
			</div>
			<Switch
				label="Sync read status"
				checked={settings.syncReadStatus}
				disabled={saving}
				onchange={() => set('syncReadStatus', String(!settings.syncReadStatus))}
			/>
		</div>
	</SectionCard>

	<SectionCard title="Scheduled messages">
		<div class="flex items-center justify-between gap-3">
			<div>
				<p class="text-xs font-bold">Vary the send time</p>
				<p class="text-xs muted">
					Each goes 1 to 3 minutes either side of the time you pick, never on a round minute.
				</p>
			</div>
			<Switch
				label="Vary the send time"
				checked={settings.scheduleJitter}
				disabled={saving}
				onchange={() => set('scheduleJitter', String(!settings.scheduleJitter))}
			/>
		</div>
	</SectionCard>

	<SectionCard title="Backup">
		<div class="space-y-3">
			<p class="text-xs leading-relaxed muted">
				People with their linked chats, tasks, tiers, rules, local agents and these settings. No
				messages, passwords, tokens or keys. It holds your notes, so keep it somewhere private.
			</p>
			<a class="btn" href={resolve('/settings/general/backup')} download data-sveltekit-reload>
				Download backup
			</a>
			<form
				method="post"
				action="?/restore"
				enctype="multipart/form-data"
				use:enhance={save}
				class="space-y-2 border-t border-hairline pt-3"
			>
				<label class="block text-xs font-bold" for="backup">Restore from a backup</label>
				<p class="text-xs muted">
					Adds what is missing and leaves what is already here. Settings and tiers come from the
					file. Rules arrive switched off.
				</p>
				<div class="flex flex-wrap items-center gap-2">
					<input
						id="backup"
						name="backup"
						type="file"
						accept=".json,application/json"
						class="min-w-0 flex-1 field text-xs"
						onchange={(e) => (chosenFile = !!e.currentTarget.files?.length)}
					/>
					<button class="btn-primary" disabled={!chosenFile || saving}>Restore</button>
				</div>
			</form>
			{#if form?.restoreProblem}
				<p role="alert" class="text-xs font-semibold text-rose-600 dark:text-rose-400">
					{form.restoreProblem}
				</p>
			{/if}
			{#if form?.restored}
				<ul role="status" class="space-y-0.5 text-xs tabular-nums">
					{#each RESTORED as [key, label] (key)}
						{@const count = form.restored[key]}
						{#if count.added || count.kept || count.unreadable}
							<li>
								<span class="font-bold">{label}:</span>
								{count.added} added, {count.kept} already here{count.unreadable
									? `, ${count.unreadable} could not be read`
									: ''}
							</li>
						{/if}
					{/each}
				</ul>
			{/if}
		</div>
	</SectionCard>
</section>

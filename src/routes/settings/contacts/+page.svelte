<script lang="ts">
	import { untrack } from 'svelte';
	import TierEditor from '#lib/TierEditor.svelte';
	import type { PageProps } from './$types';
	import CardDav from './CardDav.svelte';
	import GoogleContacts from './GoogleContacts.svelte';
	import VcardFiles from './VcardFiles.svelte';

	let { data, form }: PageProps = $props();

	const tabs = [
		{ id: 'google', label: 'Google Contacts' },
		{ id: 'carddav', label: 'CardDAV' },
		{ id: 'exports', label: 'Exports' }
	] as const;
	type Tab = (typeof tabs)[number]['id'];

	// Opens on the address book in use.
	let tab = $state<Tab>(untrack(() => (!data.connection && data.carddav ? 'carddav' : 'google')));

	/** A tab you are not looking at still says when something there waits for you. */
	const waiting = (id: Tab) => {
		const found = id === 'google' ? data.connection : id === 'carddav' ? data.carddav : null;
		return !!(found?.lastError || found?.report?.ask.length);
	};
</script>

<section class="max-w-2xl space-y-4">
	<div>
		<h2 class="text-lg font-extrabold tracking-tight">Contacts</h2>
		<p class="mt-1 text-xs leading-relaxed muted">
			Where contacts come from, and your relationship tiers. Tiers, notes, and chat rules stay in
			Yapiba.
		</p>
	</div>

	<div class="overflow-hidden card">
		<div
			class="flex flex-wrap gap-1.5 border-b border-hairline px-3.5 py-2.5"
			role="tablist"
			aria-label="Contact sources"
		>
			{#each tabs as t (t.id)}
				<button
					type="button"
					role="tab"
					id="tab-{t.id}"
					aria-controls="panel-{t.id}"
					aria-selected={tab === t.id}
					class="toggle !min-h-8 text-xs"
					onclick={() => (tab = t.id)}
				>
					{t.label}
					{#if waiting(t.id)}
						<span class="ml-1.5 size-2 rounded-full bg-amber-400" aria-hidden="true"></span>
						<span class="sr-only">needs attention</span>
					{/if}
				</button>
			{/each}
		</div>

		<!-- All stay mounted, so a chosen file or half-typed address survives a change of tab. -->
		{#each tabs as t (t.id)}
			<div
				role="tabpanel"
				id="panel-{t.id}"
				aria-labelledby="tab-{t.id}"
				class="px-3.5 py-3"
				hidden={tab !== t.id}
			>
				{#if t.id === 'google'}
					<GoogleContacts {data} />
				{:else if t.id === 'carddav'}
					<CardDav
						connection={data.carddav}
						problem={form && 'carddavProblem' in form ? form.carddavProblem : undefined}
						practice={data.sample}
					/>
				{:else}
					<VcardFiles {form} practice={data.sample} />
				{/if}
			</div>
		{/each}
	</div>

	{#if data.tiers}
		<div class="border-t border-hairline pt-4">
			<TierEditor settings={data.tiers.settings} used={data.tiers.used} {form} />
		</div>
	{/if}
</section>

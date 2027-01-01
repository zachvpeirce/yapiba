<!-- The few things about someone you change often, edited where they are shown. -->
<script lang="ts">
	import BirthdayFields from '#lib/BirthdayFields.svelte';
	import { clock } from '#lib/clock.svelte.ts';
	import { birthdayCountdown, birthdayParts, birthdayProblem, readBirthday } from '#lib/people.ts';
	import SectionCard from '#lib/SectionCard.svelte';
	import { data } from '#lib/store.svelte.ts';
	import { tierNames } from '#lib/tiers.ts';
	import type { Person } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { who, onedit }: { who: Person; onedit: () => void } = $props();

	/** What is in the boxes. It follows the contact, until you type. */
	let parts = $derived.by(() => {
		const boxes = $state(birthdayParts(who.birthday));
		return boxes;
	});
	let hint = $state('');

	function save() {
		const read = readBirthday(parts);
		// Nothing is said while a new one is still being filled in.
		const begun = who.birthday || (parts.month && parts.day);
		hint = (begun && birthdayProblem(parts)) || '';
		if (read === null) return;
		const before = who.birthday;
		who.birthday = read;
		if (before && !read) {
			const contact = who;
			offerUndo('Birthday cleared', () => (contact.birthday = before));
		}
	}
</script>

<SectionCard title="About">
	{#snippet actions()}
		<button type="button" class="btn-quiet min-h-7 pointer-coarse:min-h-10" onclick={onedit}>
			Edit profile
		</button>
	{/snippet}

	<div class="grid gap-2.5 text-xs sm:grid-cols-[6.5rem_minmax(0,1fr)] sm:items-center">
		<span class="muted">Birthday</span>
		<div>
			<BirthdayFields bind:parts onchange={save} />
			{#if hint}
				<p class="mt-1 text-[11px] text-rose-600 dark:text-rose-400" role="status">{hint}</p>
			{:else if who.birthday}
				<p class="mt-1 text-[11px] muted">{birthdayCountdown(who.birthday, clock.now)}</p>
			{/if}
		</div>

		<label class="muted" for="tier-{who.id}">Tier</label>
		<select id="tier-{who.id}" class="field !py-1" bind:value={who.tier}>
			{#each tierNames(data.tierSettings) as tier (tier)}<option>{tier}</option>{/each}
		</select>

		<label class="muted" for="about-{who.id}">How I know them</label>
		<input
			id="about-{who.id}"
			class="field !py-1"
			bind:value={who.about}
			maxlength="2000"
			placeholder="e.g. Climbing gym"
		/>
	</div>
</SectionCard>

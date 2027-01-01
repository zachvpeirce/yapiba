<!--
	Every field of a contact in one form. You work on a copy: nothing changes until Save, which
	can be undone.
-->
<script lang="ts">
	import BirthdayFields from '#lib/BirthdayFields.svelte';
	import { channelState } from '#lib/channels.svelte.ts';
	import { KNOWN_CHANNELS } from '#lib/channels.ts';
	import { reopen, type ProfileEdit } from '#lib/profileEditing.svelte.ts';
	import {
		applyDraft,
		blankWay,
		CONTACT_KINDS,
		draftProblem,
		guessKind,
		isApp,
		isChanged,
		isNewRow,
		valueKey,
		type Way
	} from '#lib/profileEdit.ts';
	import ReplyStar from '#lib/ReplyStar.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import { data, newId, person } from '#lib/store.svelte.ts';
	import { saveAndRematch, saveNow, sync } from '#lib/sync.svelte.ts';
	import { tierNames } from '#lib/tiers.ts';
	import type { Person } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { who, edit, onclose }: { who: Person; edit: ProfileEdit; onclose: () => void } = $props();

	const draft = $derived(edit.draft);
	const changed = $derived(isChanged(draft, edit.base));
	let problem = $state('');

	const apps = $derived([
		...new Set([
			...channelState.available,
			...KNOWN_CHANNELS,
			...edit.base.identities.map((i) => i.channel)
		])
	]);

	function typed(way: Way) {
		if (!isNewRow(way) || way.picked) return;
		way.kind = guessKind(way.value);
	}

	function add() {
		draft.ways.push(blankWay(newId()));
	}

	function drop(way: Way) {
		if (isNewRow(way)) draft.ways.splice(draft.ways.indexOf(way), 1);
		else way.removed = true;
	}

	function prefer(way: Way) {
		for (const w of draft.ways) w.preferred = w === way;
	}

	/** A label is kept on the contact's own number or address, so only rows with one have it. */
	const labelled = (way: Way) =>
		!isApp(way.kind) ||
		[...edit.base.phones, ...edit.base.emails].some(
			(e) => valueKey(e.e164 || e.value) === valueKey(way.value)
		);

	function cancel() {
		const kept = edit;
		const lost = changed;
		onclose();
		if (lost) offerUndo('Changes discarded', () => reopen(kept));
	}

	async function save(event: SubmitEvent) {
		event.preventDefault();
		delete edit.refused;
		problem = draftProblem(draft) ?? '';
		if (problem) return;
		if (!changed) return onclose();
		const id = who.id;
		const open = edit;
		const before = applyDraft(who, $state.snapshot(edit.base), $state.snapshot(draft), newId);
		const kept = $state.snapshot(before);
		onclose();

		const putBack = () => {
			const found = person(id);
			if (found) Object.assign(found, kept);
		};
		// A number or username you added may already have chats waiting.
		const reach = kept.identities || kept.phones || kept.emails;
		const { saving, added } = reach
			? await saveAndRematch(id)
			: { saving: await saveNow(id), added: [] };
		if (saving === 'conflict' || saving === 'invalid') {
			// What you typed comes back, to save again.
			if (saving === 'invalid') putBack();
			const refused =
				saving === 'conflict'
					? 'Changed somewhere else meanwhile. Check and save again.'
					: 'That could not be saved. Something may be too long.';
			return reopen({ ...open, refused });
		}
		const also = added.length
			? `. Linked ${added.map((l) => l.channel).join(', ')} chat${added.length > 1 ? 's' : ''}`
			: '';
		// Not yet delivered: the notice says so, and it goes when it can.
		offerUndo(`Profile ${saving === 'saved' ? 'saved' : 'changed'}${also}`, () => {
			putBack();
			// Matching again unlinks what only the change had linked.
			saveAndRematch(id);
		});
	}
</script>

<form class="mx-auto w-full max-w-2xl space-y-4" onsubmit={save} novalidate>
	<SectionCard title="Name">
		<div class="grid gap-2 sm:grid-cols-2">
			<label class="grid gap-1 text-xs font-semibold">
				First name
				<input class="w-full field !py-1" bind:value={draft.given} maxlength="500" />
			</label>
			<label class="grid gap-1 text-xs font-semibold">
				Last name
				<input class="w-full field !py-1" bind:value={draft.family} maxlength="500" />
			</label>
			<label class="grid gap-1 text-xs font-semibold">
				Nickname
				<input class="w-full field !py-1" bind:value={draft.nickname} maxlength="500" />
			</label>
			<label class="grid gap-1 text-xs font-semibold">
				Labels (comma separated)
				<input class="w-full field !py-1" bind:value={draft.labels} />
			</label>
		</div>
	</SectionCard>

	<SectionCard title="Channels" subtitle={sync.google ? 'Synced with Google Contacts' : undefined}>
		<ul class="-my-2 divide-y divide-slate-200/70 dark:divide-slate-800/80">
			{#each draft.ways as way (way.key)}
				<li class="py-2">
					{#if way.removed}
						<div class="flex items-center justify-between gap-2 text-xs muted">
							<s class="min-w-0 break-all">{way.value}</s>
							<button type="button" class="btn min-h-7" onclick={() => (way.removed = false)}>
								Undo
							</button>
						</div>
					{:else}
						<div class="flex flex-wrap items-center gap-1.5">
							<select
								class="w-36 field !py-1 max-sm:flex-1"
								aria-label="Type"
								bind:value={way.kind}
								onchange={() => (way.picked = true)}
							>
								{#if !way.kind}<option value="">Choose type…</option>{/if}
								{#each apps as app (app)}<option value={app}>{app}</option>{/each}
								{#each Object.entries(CONTACT_KINDS) as [kind, name] (kind)}
									<!-- An app may be called the same, as Email is. -->
									<option value={kind}>{name}{apps.includes(name) ? ' only' : ''}</option>
								{/each}
							</select>
							{#if way.kind === '@address'}
								<textarea
									class="field-sizing-content min-w-40 flex-1 resize-none field !py-1 max-sm:order-last max-sm:w-full max-sm:basis-full"
									rows="1"
									aria-label="Address"
									bind:value={way.value}></textarea>
							{:else}
								<input
									class="min-w-40 flex-1 field !py-1 max-sm:order-last max-sm:basis-full"
									aria-label="Number, username or address"
									placeholder="Number, username or address"
									maxlength="2000"
									bind:value={way.value}
									oninput={() => typed(way)}
								/>
							{/if}
							{#if labelled(way)}
								<input
									class="w-20 field !py-1"
									aria-label="Label"
									placeholder="Label"
									maxlength="500"
									bind:value={way.label}
								/>
							{/if}
							{#if isApp(way.kind)}
								<ReplyStar
									chosen={way.preferred}
									label="Send replies here"
									onclick={() => prefer(way)}
								/>
							{/if}
							<button type="button" class="btn-quiet min-h-8" onclick={() => drop(way)}>
								Remove
							</button>
						</div>
					{/if}
				</li>
			{/each}
		</ul>
		<button type="button" class="mt-3 btn" onclick={add}>+ Channel</button>
	</SectionCard>

	<SectionCard title="You and them">
		<div class="grid gap-2 sm:grid-cols-2">
			<label class="grid gap-1 text-xs font-semibold">
				Tier
				<select class="w-full field !py-1" bind:value={draft.tier}>
					{#each tierNames(data.tierSettings) as tier (tier)}<option>{tier}</option>{/each}
				</select>
			</label>
			<div class="grid gap-1 text-xs font-semibold">
				Birthday
				<BirthdayFields bind:parts={draft.birthday} />
			</div>
			<label class="grid gap-1 text-xs font-semibold">
				How I know them
				<input class="w-full field !py-1" bind:value={draft.about} maxlength="2000" />
			</label>
			<label class="grid gap-1 text-xs font-semibold">
				Keep in touch
				<select class="w-full field !py-1" bind:value={draft.keepInTouch}>
					<option value="">As your rules say</option>
					{#each [7, 14, 30, 60, 90, 180] as days (days)}
						<option value={String(days)}>Every {days} days</option>
					{/each}
					{#if draft.keepInTouch && !['0', '7', '14', '30', '60', '90', '180'].includes(draft.keepInTouch)}
						<option value={draft.keepInTouch}>Every {draft.keepInTouch} days</option>
					{/if}
					<option value="0">Never</option>
				</select>
			</label>
		</div>
		<div class="mt-3 grid gap-2.5 border-t border-hairline pt-3 text-xs">
			<label class="flex items-center justify-between gap-3">
				<span>
					<span class="font-semibold">Do not contact</span>
					<span class="block text-[11px] muted">Stops reach-outs, follow-ups, and drafts.</span>
				</span>
				<input type="checkbox" bind:checked={draft.doNotContact} />
			</label>
			<label class="flex items-center justify-between gap-3">
				<span>
					<span class="font-semibold">Never needs a reply</span>
					<span class="block text-[11px] muted">Their chats will not surface as unanswered.</span>
				</span>
				<input type="checkbox" bind:checked={draft.noReplies} />
			</label>
		</div>
	</SectionCard>

	<SectionCard title="Work and Google note">
		<div class="grid gap-2 sm:grid-cols-2">
			<label class="grid gap-1 text-xs font-semibold">
				Company
				<input class="w-full field !py-1" bind:value={draft.company} maxlength="500" />
			</label>
			<label class="grid gap-1 text-xs font-semibold">
				Job title
				<input class="w-full field !py-1" bind:value={draft.jobTitle} maxlength="500" />
			</label>
			<label class="grid gap-1 text-xs font-semibold sm:col-span-2">
				Note in Google Contacts
				<textarea class="w-full field font-normal" rows="3" bind:value={draft.googleNote}
				></textarea>
			</label>
		</div>
	</SectionCard>

	<div class="sticky bottom-0 z-10 flex items-center justify-end gap-2 card px-3.5 py-2.5">
		<p
			class={[
				'mr-auto text-xs',
				problem || edit.refused ? 'text-rose-600 dark:text-rose-400' : 'muted'
			]}
			role="status"
		>
			{problem || edit.refused || (changed ? 'Unsaved changes' : 'No changes')}
		</p>
		<button type="button" class="btn" onclick={cancel}>Cancel</button>
		<button class="btn-primary">Save</button>
	</div>
</form>

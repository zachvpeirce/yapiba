<!-- Someone no contact is linked to. Nothing is linked or added on a guess: you say. -->
<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { displayName } from '#lib/contact.ts';
	import { askContact, askLink, askUnlink } from '#lib/messages.svelte.ts';
	import { finder } from '#lib/find.svelte.ts';
	import { findContacts } from '#lib/people.ts';
	import { data, person } from '#lib/store.svelte.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';
	import type { Unknown } from '#lib/types.ts';

	let { who }: { who: Unknown } = $props();

	const candidates = $derived(who.candidates.flatMap((id) => person(id) ?? []));
	let busy = $state(false);
	let failed = $state(false);

	// Picking someone you already have.
	let picking = $state(false);
	let query = $state('');
	const search = finder(() => (picking ? query : ''), ['people']);
	const found = $derived(
		picking
			? findContacts(data.people, query.trim() ? (search.people ?? new Map()) : undefined, who.name)
			: []
	);

	function pick(personId: string) {
		const { identityId } = who;
		const chosen = person(personId);
		if (!chosen) return;
		send(async () => {
			const got = await askLink(identityId, personId, true);
			// One tap, so it can be taken back.
			if (got.done) {
				offerUndo(`Linked to ${displayName(chosen)}`, () => {
					askUnlink(identityId, personId)
						.then(invalidateAll)
						.catch(() => {});
				});
			}
			return got;
		});
	}

	// A new contact starts with the network's name for them, unless that is only a number.
	let adding = $state(false);
	let name = $state('');

	function startAdding() {
		name = /^[+\d\s().-]*$/.test(who.name) || who.name === 'Unknown' ? '' : who.name;
		adding = true;
	}

	const answer = (personId: string, yes: boolean) =>
		send(() => askLink(who.identityId, personId, yes));

	function add(event: SubmitEvent) {
		event.preventDefault();
		if (name.trim()) send(() => askContact(who.identityId, name.trim()));
	}

	async function send(ask: () => Promise<{ done: boolean }>) {
		busy = true;
		try {
			failed = !(await ask()).done;
			// Picks up the contact as it is now, and looks at the conversation again.
			await invalidateAll();
		} catch {
			failed = true;
		} finally {
			busy = false;
		}
	}
</script>

<div class="mt-2 rounded-md bg-slate-200 px-2.5 py-1.5 text-xs dark:bg-slate-800">
	<p>
		Not linked to a contact{candidates.length > 1 ? '. Which one is this?' : ''}
	</p>
	{#each candidates as candidate (candidate.id)}
		<div class="mt-1.5 flex flex-wrap items-center gap-1.5">
			<span class="min-w-0 flex-1">
				Is this
				<a class="font-bold underline" href={resolve('/people/[id]', { id: candidate.id })}>
					{displayName(candidate)}
				</a>?
			</span>
			<button class="btn-primary" disabled={busy} onclick={() => answer(candidate.id, true)}>
				Yes
			</button>
			<button class="btn" disabled={busy} onclick={() => answer(candidate.id, false)}>No</button>
		</div>
	{/each}
	{#if adding}
		<form class="mt-1.5 flex flex-wrap items-center gap-1.5" onsubmit={add}>
			<!-- svelte-ignore a11y_autofocus -->
			<input
				bind:value={name}
				class="min-w-32 flex-1 field"
				maxlength="200"
				aria-label="Name for the new contact"
				placeholder="Their name"
				autofocus
			/>
			<button class="btn-primary" disabled={busy || !name.trim()}>Add contact</button>
			<button type="button" class="btn-quiet" onclick={() => (adding = false)}>Cancel</button>
		</form>
	{:else if picking}
		<div class="mt-1.5">
			<div class="flex items-center gap-1.5">
				<!-- svelte-ignore a11y_autofocus -->
				<input
					bind:value={query}
					type="search"
					class="min-w-0 flex-1 field"
					aria-label="Search your contacts"
					placeholder="Search your contacts"
					autofocus
				/>
				<button class="btn-quiet" onclick={() => (picking = false)}>Cancel</button>
			</div>
			<ul class="mt-1 max-h-48 overflow-y-auto">
				{#each found as match (match.id)}
					<li>
						<button
							class="mt-1 btn w-full !justify-start"
							disabled={busy}
							onclick={() => pick(match.id)}
						>
							<span class="truncate">{displayName(match)}</span>
							<span class="truncate font-normal muted">{match.phones[0]?.value ?? ''}</span>
						</button>
					</li>
				{:else}
					<li class="py-1 muted">{query.trim() ? 'No one matches.' : 'Type a name or number.'}</li>
				{/each}
			</ul>
		</div>
	{:else}
		<div class="mt-1.5 flex flex-wrap gap-1.5">
			<button class="btn" onclick={() => (picking = true)}>Link to a contact</button>
			<button class="btn" onclick={startAdding}>+ New contact</button>
		</div>
	{/if}
	{#if failed}<p class="mt-1" role="status">That did not save. Try again.</p>{/if}
</div>

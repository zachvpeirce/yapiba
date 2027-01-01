<!-- Choose one of your chats to link to a contact. Nothing is linked until you tap Link. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { displayName } from '#lib/contact.ts';
	import SearchInput from '#lib/SearchInput.svelte';
	import type { Linkable } from '#lib/inbox.ts';
	import { askLink, askLinkable, askUnlink } from '#lib/messages.svelte.ts';
	import { valueKey } from '#lib/profileEdit.ts';
	import { ago } from '#lib/rules.ts';
	import { person } from '#lib/store.svelte.ts';
	import { saveNow } from '#lib/sync.svelte.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let {
		personId,
		onclose,
		onmanual
	}: { personId: string; onclose: () => void; onmanual: () => void } = $props();

	let query = $state('');
	let box = $state<HTMLInputElement>();
	let chats = $state.raw<Linkable[]>();
	let failed = $state('');
	let busy = $state(false);
	let asked = 0;

	async function search(typed: string) {
		const turn = ++asked;
		try {
			const found = (await askLinkable(personId, typed)).chats;
			// A slower answer to an earlier word is out of date.
			if (turn !== asked) return;
			chats = found;
			failed = '';
		} catch {
			if (turn === asked) failed = 'Could not search. Check your connection.';
		}
	}

	$effect(() => {
		const typed = query.trim();
		const wait = setTimeout(() => untrack(() => search(typed)), typed ? 200 : 0);
		return () => clearTimeout(wait);
	});

	const hasNumber = (id: string, key: string) =>
		!!person(id)?.phones.some((p) => valueKey(p.e164 || p.value) === key);

	async function link(chat: Linkable) {
		busy = true;
		const id = personId;
		const key = chat.handle ? valueKey(chat.handle) : '';
		const had = hasNumber(id, key);
		try {
			await saveNow(id);
			if (!(await askLink(chat.identityId, id, true)).done) throw new Error('refused');
			await invalidateAll();
			const unlink = async () => {
				try {
					await askUnlink(chat.identityId, id);
					await invalidateAll();
					// Linking also wrote the number on the contact: take that back too.
					const who = person(id);
					if (who && !had) who.phones = who.phones.filter((p) => valueKey(p.value) !== key);
				} catch {
					offerUndo(`Could not unlink the ${chat.channel} chat. Try again?`, unlink);
				}
			};
			offerUndo(`${chat.channel} chat linked`, unlink);
			onclose();
		} catch {
			failed = 'That did not link. Try again.';
		} finally {
			busy = false;
		}
	}

	function show(dialog: HTMLDialogElement) {
		dialog.showModal();
		untrack(() => box)?.focus();
		return () => dialog.close();
	}
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog
	{@attach show}
	{onclose}
	onclick={(e) => e.target === e.currentTarget && onclose()}
	aria-label="Add a channel"
	class="anim-dialog m-auto w-[calc(100%-1.5rem)] max-w-lg overflow-hidden card p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/50 dark:text-slate-100"
>
	<div class="flex max-h-[80dvh] flex-col">
		<div class="flex items-center justify-between border-b border-hairline px-3.5 py-2.5">
			<h2 class="eyebrow">Add a channel</h2>
			<button type="button" class="btn-quiet min-h-7 px-2" aria-label="Close" onclick={onclose}>
				✕
			</button>
		</div>
		<div class="px-3.5 py-2.5">
			<SearchInput
				bind:value={query}
				bind:ref={box}
				maxlength={100}
				aria-label="Search your chats"
				placeholder="Search your chats"
			/>
		</div>
		{#if failed}
			<p class="px-3.5 pb-2 text-xs text-rose-600 dark:text-rose-400" role="status">{failed}</p>
		{/if}
		<ul class="min-h-0 flex-1 overflow-y-auto" aria-busy={!chats}>
			{#each chats ?? [] as chat (chat.identityId)}
				{@const owner = chat.contactId ? person(chat.contactId) : undefined}
				<li class="flex items-center gap-3 border-t border-hairline px-3.5 py-2">
					<ChannelIcon channel={chat.channel} />
					<div class="min-w-0 flex-1">
						<p class="flex items-baseline gap-2">
							<span class="truncate text-xs font-semibold">{chat.name}</span>
							<span class="shrink-0 text-[11px] muted">{chat.channel}</span>
						</p>
						<p class="truncate text-[11px] muted">
							{[chat.handle !== chat.name && chat.handle, chat.text].filter(Boolean).join(' · ')}
						</p>
						<p class="text-[11px] muted">
							{chat.lastAt ? ago(chat.lastAt, new Date()) : ''}
							{#if chat.contactId}
								· linked to {owner ? displayName(owner) : 'another contact'}
							{/if}
						</p>
					</div>
					{#if !chat.contactId}
						<button type="button" class="btn-primary" disabled={busy} onclick={() => link(chat)}>
							Link
						</button>
					{/if}
				</li>
			{:else}
				<li class="border-t border-hairline px-3.5 py-3 text-xs muted">
					{chats ? 'No chats match.' : 'Looking…'}
				</li>
			{/each}
		</ul>
		<div class="border-t border-hairline px-2 py-1.5">
			<button type="button" class="btn-quiet" onclick={onmanual}>
				+ Enter a number or username instead
			</button>
		</div>
	</div>
</dialog>

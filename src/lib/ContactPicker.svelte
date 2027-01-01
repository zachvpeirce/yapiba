<!--
	Choosing one contact out of hundreds: type part of a name, number or address and pick from the
	few that match. An empty box means no contact.
-->
<script lang="ts">
	import { displayName } from '#lib/contact.ts';
	import { finder } from '#lib/find.svelte.ts';
	import { findContacts } from '#lib/people.ts';
	import { data, person } from '#lib/store.svelte.ts';

	let {
		value,
		onpick,
		label = 'Contact',
		placeholder = 'No contact',
		class: extra = ''
	}: {
		value: string;
		/** Given '' when the contact is cleared. */
		onpick: (id: string) => void;
		label?: string;
		placeholder?: string;
		class?: string;
	} = $props();

	const listId = $props.id();
	const chosen = $derived(value ? person(value) : undefined);
	/** What is being typed; unset while the box only shows who is chosen. */
	let typed = $state<string>();
	let active = $state(0);
	const search = finder(() => typed ?? '', ['people']);
	const found = $derived(search.people ? findContacts(data.people, search.people) : []);
	const open = $derived(!!typed?.trim());

	function pick(id: string) {
		typed = undefined;
		if (id !== value) onpick(id);
	}

	function keydown(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (event.key === 'Enter') {
			// Never sends the form around it.
			event.preventDefault();
			if (open && !search.waiting && found[active]) pick(found[active].id);
		} else if (open && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
			event.preventDefault();
			const step = event.key === 'ArrowDown' ? 1 : -1;
			active = found.length ? (active + step + found.length) % found.length : 0;
		} else if (event.key === 'Escape' && typed !== undefined) {
			// Only puts the box back; the dialog around it stays.
			event.preventDefault();
			event.stopPropagation();
			typed = undefined;
		}
	}
</script>

<div class={['relative', extra]}>
	<input
		type="text"
		role="combobox"
		autocomplete="off"
		class={['w-full field !py-1', chosen && 'pr-8']}
		aria-label={label}
		aria-expanded={open}
		aria-controls={listId}
		aria-autocomplete="list"
		aria-activedescendant={open && found[active] ? `${listId}-${active}` : undefined}
		placeholder={chosen ? undefined : placeholder}
		value={typed ?? (chosen ? displayName(chosen) : '')}
		onfocus={(e) => e.currentTarget.select()}
		oninput={(e) => {
			typed = e.currentTarget.value;
			active = 0;
		}}
		onblur={() => {
			// Emptying the box clears the contact; anything half typed is dropped.
			if (typed !== undefined && !typed.trim()) pick('');
			else typed = undefined;
		}}
		onkeydown={keydown}
	/>
	{#if chosen}
		<button
			type="button"
			class="absolute inset-y-0 right-0 flex w-8 cursor-pointer items-center justify-center muted hover:text-slate-900 dark:hover:text-white"
			aria-label="Clear contact"
			title="Clear"
			onclick={() => pick('')}
		>
			✕
		</button>
	{/if}
	{#if open}
		<ul
			id={listId}
			role="listbox"
			aria-label={label}
			class="absolute inset-x-0 top-full z-20 mt-1 max-h-60 min-w-52 overflow-y-auto rounded-lg border border-hairline surface-panel p-1 shadow-lg"
		>
			{#each found as p, i (p.id)}
				<!-- The keyboard works from the box above. -->
				<!-- svelte-ignore a11y_click_events_have_key_events -->
				<li
					id="{listId}-{i}"
					role="option"
					aria-selected={i === active}
					class={[
						'flex cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs pointer-coarse:py-2.5',
						i === active && 'bg-blue-500/15'
					]}
					onpointerenter={() => (active = i)}
					onpointerdown={(e) => e.preventDefault()}
					onclick={() => pick(p.id)}
				>
					<span class="truncate font-semibold">{displayName(p)}</span>
					<span class="shrink-0 text-[11px] muted">{p.tier}</span>
				</li>
			{:else}
				<li class="px-2 py-1.5 text-xs muted">No one matches.</li>
			{/each}
		</ul>
	{/if}
</div>

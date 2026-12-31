<!--
	Every way to reach someone, a row for each app. The star is where replies go; removing is in
	the menu and can be undone.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import ChatSearch from '#lib/ChatSearch.svelte';
	import type { Linked } from '#lib/inbox.ts';
	import { mapsUrl, safeHttpUrl } from '#lib/linkify.ts';
	import { askLink, askLinked, askUnlink, fresh } from '#lib/messages.svelte.ts';
	import {
		applyDraft,
		CONTACT_KINDS,
		draftOf,
		guessKind,
		isApp,
		isContactKind,
		toWays,
		type Way
	} from '#lib/profileEdit.ts';
	import ReplyStar from '#lib/ReplyStar.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import {
		confirmIdentity,
		newId,
		person,
		preferIdentity,
		removeIdentity
	} from '#lib/store.svelte.ts';
	import { channelText } from '#lib/style.ts';
	import { saveAndRematch } from '#lib/sync.svelte.ts';
	import type { Person } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { who, onmanual }: { who: Person; onmanual: () => void } = $props();

	const ways = $derived(toWays(who));

	// Chats with neither a number nor a username are on no list of the contact's.
	let unnamed = $state.raw<Linked[]>([]);
	let failed = $state(false);
	async function load(id: string) {
		try {
			unnamed = (await askLinked(id)).linked.filter((l) => !l.handle);
			failed = false;
		} catch {
			failed = true;
		}
	}
	$effect(() => {
		void fresh.tick;
		const id = who.id;
		untrack(() => load(id));
	});

	function remove(way: Way) {
		const id = who.id;
		const base = $state.snapshot(who);
		const draft = draftOf(base);
		for (const w of draft.ways) w.removed = w.key === way.key;
		const before = $state.snapshot(applyDraft(who, base, draft, newId));
		offerUndo(`${nameOf(way.kind)} removed`, () => {
			const found = person(id);
			if (found) Object.assign(found, before);
			saveAndRematch(id);
		});
		saveAndRematch(id);
	}

	async function unlinkUnnamed(item: Linked) {
		const id = who.id;
		const change = async (ask: () => Promise<{ done: boolean }>) => {
			try {
				failed = !(await ask()).done;
				await invalidateAll();
				await load(id);
			} catch {
				failed = true;
			}
		};
		await change(() => askUnlink(item.identityId, id));
		offerUndo(`${item.channel} removed`, () => change(() => askLink(item.identityId, id, true)));
	}

	const nameOf = (kind: string) => (isContactKind(kind) ? CONTACT_KINDS[kind] : kind);

	/** Where a value can be opened: a number, an address, a page or a map. */
	function linkFor(way: Way): string | undefined {
		if (way.kind === '@address') return mapsUrl(way.value);
		if (way.kind === '@website') return safeHttpUrl(way.value, true);
		const looks = isApp(way.kind) ? guessKind(way.value) : way.kind;
		if (looks === '@phone') return `tel:${way.value.replace(/[^+\d]/g, '')}`;
		if (looks === '@email') return `mailto:${way.value}`;
	}

	let searching = $state(false);

	// One menu at a time, fixed to the screen so the card does not cut it off.
	let menu = $state.raw<{
		key: string;
		from: HTMLElement;
		top?: number;
		bottom?: number;
		right: number;
		remove: () => void;
	}>();
	function openMenu(event: MouseEvent, key: string, removal: () => void) {
		if (menu?.key === key) return (menu = undefined);
		const from = event.currentTarget as HTMLElement;
		const box = from.getBoundingClientRect();
		// Upwards where there is no room under the button.
		const place =
			window.innerHeight - box.bottom > 64
				? { top: box.bottom + 4 }
				: { bottom: window.innerHeight - box.top + 4 };
		menu = { key, from, ...place, right: window.innerWidth - box.right, remove: removal };
	}
	/** Escape and Tab close the menu, carrying on from the button that opened it. */
	function menuKeys(event: KeyboardEvent) {
		if (!menu || (event.key !== 'Escape' && event.key !== 'Tab')) return;
		menu.from.focus();
		menu = undefined;
	}
	const focus = (button: HTMLButtonElement) => button.focus();
</script>

<svelte:window
	onkeydown={menuKeys}
	onpointerdown={(e) => {
		if (!(e.target as Element).closest?.('[data-row-menu]')) menu = undefined;
	}}
	onresize={() => (menu = undefined)}
/>
<svelte:document onscrollcapture={() => (menu = undefined)} />

{#snippet label(kind: string)}
	<span
		class={[
			'flex w-full items-center gap-1.5 text-xs font-bold',
			isApp(kind) ? channelText(kind) : 'muted'
		]}
	>
		<ChannelIcon channel={nameOf(kind)} bare />
		<span class="truncate" aria-hidden="true">{nameOf(kind)}</span>
	</span>
{/snippet}

{#snippet kebab(key: string, about: string, removal: () => void)}
	<button
		type="button"
		data-row-menu
		class="btn-quiet w-8 shrink-0 !px-0 text-base pointer-coarse:w-11"
		aria-haspopup="menu"
		aria-expanded={menu?.key === key}
		aria-label="More for {about}"
		onclick={(e) => openMenu(e, key, removal)}
	>
		⋮
	</button>
{/snippet}

<SectionCard title="Channels">
	{#snippet actions()}
		<button
			type="button"
			class="btn-quiet min-h-7 pointer-coarse:min-h-10"
			onclick={() => (searching = true)}
		>
			+ Channel
		</button>
	{/snippet}

	<ul class="-my-2 divide-y divide-slate-200/70 dark:divide-slate-800/80">
		{#each ways as way (way.key)}
			{@const href = linkFor(way)}
			{@const unchecked = way.identity && !way.identity.confirmed}
			<li class="flex items-center gap-2 py-2">
				<div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
					{@render label(way.kind)}
					<span class="min-w-0 text-sm font-medium break-all whitespace-pre-wrap">
						{#if href}
							<a
								{href}
								class="text-blue-600 hover:underline dark:text-blue-400"
								target={href.startsWith('http') ? '_blank' : undefined}
								rel="noopener noreferrer nofollow"
							>
								{way.value}
							</a>
						{:else}
							{way.value}
						{/if}
						{#if way.label}<span class="ml-1 text-[11px] font-normal muted">{way.label}</span>{/if}
					</span>
					{#if unchecked}
						<span class="flex w-full items-center gap-1.5 text-xs">
							Is this {who.name.given || 'them'}?
							<button
								type="button"
								class="btn-primary min-h-7"
								onclick={() => confirmIdentity(who.id, way.identity!.id)}
							>
								Yes
							</button>
							<button
								type="button"
								class="btn min-h-7"
								onclick={() => removeIdentity(who.id, way.identity!.id)}
							>
								No
							</button>
						</span>
					{/if}
				</div>
				{#if way.identity && !unchecked}
					<ReplyStar
						chosen={way.preferred}
						label="Send replies on {way.kind} to {way.value}"
						onclick={() => preferIdentity(who.id, way.identity!.id)}
					/>
				{/if}
				{@render kebab(way.key, way.value, () => remove(way))}
			</li>
		{/each}
		{#each unnamed as item (item.identityId)}
			<li class="flex items-center gap-2 py-2">
				<div class="flex min-w-0 flex-1 flex-col items-start gap-0.5">
					{@render label(item.channel)}
					<span class="min-w-0 text-sm font-medium break-all">{item.name}</span>
				</div>
				{@render kebab(item.identityId, item.name, () => unlinkUnnamed(item))}
			</li>
		{/each}
		{#if !ways.length && !unnamed.length}
			<li class="py-2 text-xs muted">No channels added yet.</li>
		{/if}
	</ul>
	{#if failed}
		<p class="mt-2 text-xs text-rose-600 dark:text-rose-400" role="status">
			Could not update linked chats. Check your connection.
			<button type="button" class="btn-quiet min-h-7 px-2" onclick={() => load(who.id)}>
				Try again
			</button>
		</p>
	{/if}
</SectionCard>

{#if menu}
	<div
		data-row-menu
		role="menu"
		class="anim-popover fixed z-30 min-w-36 rounded-lg border border-slate-300 surface-panel p-1 shadow-xl dark:border-slate-700"
		style:top={menu.top === undefined ? undefined : `${menu.top}px`}
		style:bottom={menu.bottom === undefined ? undefined : `${menu.bottom}px`}
		style:right="{menu.right}px"
	>
		<button
			{@attach focus}
			type="button"
			role="menuitem"
			class="btn-quiet w-full !justify-start text-rose-600 dark:text-rose-400"
			onclick={() => {
				const removal = menu!.remove;
				menu = undefined;
				removal();
			}}
		>
			Remove
		</button>
	</div>
{/if}

{#if searching}
	<ChatSearch
		personId={who.id}
		onclose={() => (searching = false)}
		onmanual={() => {
			searching = false;
			onmanual();
		}}
	/>
{/if}

<!--
	Starting a chat: one search for who (existing chats, saved contacts, and, on the network you
	pick, people who are not in your contacts or a number you type), then the first message.
	Nothing is made before Send.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { untrack } from 'svelte';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import { displayName } from '#lib/contact.ts';
	import type { InboxRow } from '#lib/inbox.ts';
	import {
		askAgain,
		askFind,
		askInbox,
		askStart,
		askStartable,
		type Found,
		type Startable
	} from '#lib/messages.svelte.ts';
	import {
		addressOf,
		badTitle,
		fairShare,
		isGroup,
		lacking,
		NEW_CHAT,
		strangerAddress
	} from '#lib/newChat.ts';
	import { data, person } from '#lib/store.svelte.ts';
	import { channelSend } from '#lib/style.ts';
	import type { Channel, Conversation, Person } from '#lib/types.ts';

	/** Someone chosen, on the network they were chosen on. */
	type Pick = {
		key: string;
		name: string;
		detail: string;
		channel: Channel;
		accountId: string;
		/** A saved contact, which the server checks and links. */
		personId?: string;
		phone?: string;
		username?: string;
	};

	let seed = $state(page.url.searchParams.get('person') ?? '');
	let picks = $state<Pick[]>([]);
	let search = $state('');
	/** The network chip. Empty is all of them. */
	let filter = $state<Channel | ''>('');
	let title = $state('');
	let text = $state('');
	/** `of` says whose chats it names, so an old answer offers nobody else's. */
	let startable = $state.raw<Startable & { of?: string }>();
	let failed = $state(false);
	let busy = $state(false);
	let said = $state('');
	/**
	 * Set while a tap may still be finished or must not be repeated, so the choice stays put. Only
	 * word that no chat was made lets go of it.
	 */
	let held = $state<'unanswered' | 'made' | 'unsure'>();
	let opened = $state('');
	let id = crypto.randomUUID();
	/** Who, where and the group's name: not to be changed while a tap is out or held. */
	const locked = $derived(busy || !!held);

	const savedPicks = $derived(
		picks.flatMap((p) => (p.personId ? data.people.filter((who) => who.id === p.personId) : []))
	);
	const group = $derived(isGroup(picks));
	const unwanted = (p: Person) => !!(p.doNotContact || p.archivedAt);

	$effect(() => {
		const only = picks.length === 1 ? picks[0].personId : undefined;
		let stale = false;
		askStartable(only)
			.then((found) => {
				if (stale) return;
				startable = { ...found, of: only };
				failed = false;
			})
			.catch(() => (failed = true));
		return () => (stale = true);
	});

	/** One account for each channel that can start a chat from here. */
	const channels = $derived(
		(startable?.accounts ?? [])
			.filter((a) => NEW_CHAT[a.channel as Channel])
			.filter((a, i, all) => all.findIndex((b) => b.channel === a.channel) === i)
			.map((a) => ({
				accountId: a.accountId,
				channel: a.channel as Channel,
				finds: !!a.finds,
				open: a.starts && !!startable?.sending,
				chat: startable?.of === picks[0]?.personId && picks.length === 1 ? a.chat : undefined,
				why: a.starts
					? undefined
					: a.accountId.startsWith('matrix:')
						? 'Set up bridge sign-in in Settings → Channels first.'
						: `Yapiba cannot start chats on ${a.channel} here.`
			}))
	);
	const elsewhere = $derived([
		...new Set(
			(startable?.accounts ?? []).map((a) => a.channel).filter((c) => !NEW_CHAT[c as Channel])
		)
	]);

	/** Everyone in a chat is on one network, the one of the first chosen. */
	const lockedTo = $derived(picks[0]?.channel);
	const scope = $derived(lockedTo ?? (filter || undefined));
	const scoped = $derived(channels.find((c) => c.channel === scope));
	const chosen = $derived(channels.find((c) => c.channel === lockedTo && c.open));
	const most = $derived(lockedTo ? NEW_CHAT[lockedTo]?.most : undefined);
	const full = $derived(!!most && picks.length >= most);

	// A person you came from is the first choice, on the first network that can reach them.
	$effect(() => {
		if (!seed || !startable) return;
		const who = data.people.find((p) => p.id === seed);
		const there = who && channels.find((c) => c.open && addressOf(who, c.channel));
		if (who && there && !unwanted(who) && untrack(() => !picks.length))
			pick(contactPick(who, there));
		seed = '';
	});

	// A different choice is a different chat.
	$effect(() => {
		void [picks.map((p) => p.key).join(), title];
		if (untrack(() => !held)) {
			id = crypto.randomUUID();
			said = '';
			opened = '';
		}
	});

	const query = $derived(search.trim());
	const lower = $derived(query.toLowerCase());
	const digits = $derived(query.replace(/\D/g, ''));

	/** Chats you already have that match: they open instead of starting anything. */
	let chats = $state.raw<{ row: InboxRow; name: string }[]>([]);
	$effect(() => {
		const wanted = query;
		if (wanted.length < 2 || picks.length) {
			chats = [];
			return;
		}
		let stale = false;
		const timer = setTimeout(() => {
			askInbox({
				kind: 'all',
				channel: filter || 'all',
				unread: false,
				unanswered: false,
				search: wanted,
				limit: 20
			})
				.then((found) => {
					if (stale) return;
					const q = wanted.toLowerCase();
					chats = found.rows
						.map((row) => ({ row, name: chatName(row.conversation) }))
						.filter(
							({ row, name }) =>
								name.toLowerCase().includes(q) || row.conversation.handle?.includes(wanted)
						)
						.slice(0, 4);
				})
				.catch(() => !stale && (chats = []));
		}, 250);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	});

	function chatName(c: Conversation) {
		if (c.kind === 'group') return c.title ?? 'Group';
		const who = person(c.participantIds[0]);
		return who ? displayName(who) : c.unknown?.[0]?.name || c.handle || 'Conversation';
	}

	function chatLink(c: Conversation) {
		if (c.kind === 'group') return resolve('/group/[id]', { id: c.id });
		const who = person(c.participantIds[0]);
		if (!who) return resolve('/thread/[id]', { id: c.id });
		return `${resolve('/thread/[id]', { id: who.id })}?chat=${encodeURIComponent(c.id)}`;
	}

	type Choice = (typeof channels)[number];

	/** Saved contacts that match, one row for each network they can be reached on. */
	const contactRows = $derived.by(() => {
		if (!lower) return [];
		const rows: { who: Person; there: Choice }[] = [];
		for (const who of data.people) {
			if (who.archivedAt) continue;
			const match =
				displayName(who).toLowerCase().includes(lower) ||
				(digits.length >= 4 && who.phones.some((n) => n.value.replace(/\D/g, '').includes(digits)));
			if (!match) continue;
			for (const there of channels) {
				if (scope && there.channel !== scope) continue;
				if (there.open && addressOf(who, there.channel)) rows.push({ who, there });
			}
		}
		return fairShare(rows, (r) => r.there.channel, 10);
	});

	/** People on the picked network who are not in your contacts, and a number you typed. */
	let finding = $state(false);
	let found = $state.raw<{ of: string; people: Found[]; typed?: Found; searched: boolean }>();
	$effect(() => {
		const there = scoped;
		const wanted = query;
		if (!there?.open || wanted.length < 2) {
			found = undefined;
			finding = false;
			return;
		}
		let stale = false;
		finding = true;
		const timer = setTimeout(() => {
			askFind(there.accountId, wanted)
				.then((answer) => !stale && (found = { ...answer, of: there.accountId }))
				.catch(() => !stale && (found = undefined))
				.finally(() => !stale && (finding = false));
		}, 300);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	});

	const shownContacts = $derived(new Set(contactRows.map((r) => r.who.id)));
	const networkRows = $derived.by(() => {
		if (!found || found.of !== scoped?.accountId) return [];
		// Whoever the network names comes before the same number as typed, and each shows once.
		const seen = new Set<string>();
		return [...found.people, ...(found.typed ? [found.typed] : [])].filter((f) => {
			const key = (f.phone ?? f.username ?? '').toLowerCase();
			if (!key || seen.has(key) || (f.personId && shownContacts.has(f.personId))) return false;
			seen.add(key);
			return true;
		});
	});

	const wrong = $derived(lockedTo && group ? badTitle(lockedTo, title) : undefined);
	const problem = $derived(
		lockedTo
			? lacking(
					lockedTo,
					picks.map((p) => ({
						name: p.name,
						address: p.personId
							? addressOf(
									data.people.find((w) => w.id === p.personId)!,
									lockedTo
								)
							: strangerAddress(lockedTo, p)
					}))
				)
			: undefined
	);
	const existing = $derived(chosen?.chat);
	const ready = $derived(
		!!(chosen && picks.length && text.trim() && startable?.sending) &&
			!wrong &&
			!problem &&
			!existing &&
			!savedPicks.some(unwanted) &&
			held !== 'unsure' &&
			!busy
	);

	function chatHref(conversationId: string) {
		if (group) return resolve('/group/[id]', { id: conversationId });
		const who = savedPicks[0];
		return who
			? `${resolve('/thread/[id]', { id: who.id })}?chat=${encodeURIComponent(conversationId)}`
			: resolve('/thread/[id]', { id: conversationId });
	}

	function contactPick(who: Person, there: Choice): Pick {
		const address = addressOf(who, there.channel);
		return {
			key: `p:${who.id}:${there.channel}`,
			name: displayName(who),
			detail: address?.phone ?? (address?.username ? `@${address.username}` : ''),
			channel: there.channel,
			accountId: there.accountId,
			personId: who.id
		};
	}

	function foundPick(who: Found, there: Choice): Pick {
		const detail = who.phone ?? `@${who.username}`;
		return who.personId
			? {
					key: `p:${who.personId}:${there.channel}`,
					name: who.name,
					detail,
					channel: there.channel,
					accountId: there.accountId,
					personId: who.personId
				}
			: {
					key: `a:${there.channel}:${(who.phone ?? who.username)!.toLowerCase()}`,
					name: who.name,
					detail,
					channel: there.channel,
					accountId: there.accountId,
					phone: who.phone,
					username: who.username
				};
	}

	/** Choosing someone again takes them out. The first one chosen sets the network. */
	function pick(next: Pick) {
		if (locked) return;
		if (picks.some((p) => p.key === next.key)) {
			picks = picks.filter((p) => p.key !== next.key);
		} else if (!picks.length || next.channel === lockedTo) {
			if (full) return;
			picks = [...picks, next];
			filter = next.channel;
			search = '';
		}
	}

	function chooseChip(channel: Channel | '') {
		if (!locked && !picks.length) filter = channel;
	}

	async function send() {
		if (!ready) return;
		busy = true;
		said = '';
		try {
			const got = await askStart({
				id,
				account: chosen!.accountId,
				people: picks.flatMap((p) => (p.personId ? [p.personId] : [])),
				others: picks
					.filter((p) => !p.personId)
					.map((p) => ({ name: p.name, phone: p.phone, username: p.username })),
				title: group ? title : '',
				text
			});
			askAgain();
			if (got.conversationId && !got.refused) {
				await goto(chatHref(got.conversationId));
				return;
			}
			said = got.refused ?? '';
			opened = got.conversationId ?? '';
			if (got.unsure) held = 'unsure';
			else if (got.made || got.conversationId) held = 'made';
			else if (got.none) held = undefined;
			// Nothing was made, so the next tap is a new one.
			if (!held) id = crypto.randomUUID();
		} catch {
			// The same id again cannot make a second chat, so it and the choice are kept.
			held ??= 'unanswered';
			said = 'Yapiba did not answer. Send again to see what happened.';
		} finally {
			busy = false;
		}
	}
</script>

<svelte:head><title>New message · Yapiba</title></svelte:head>

{#snippet row(r: {
	key: string;
	name: string;
	detail: string;
	channel: Channel;
	why?: string;
	onpick: () => void;
})}
	{@const on = picks.some((p) => p.key === r.key)}
	<li>
		<button
			type="button"
			class="btn-quiet w-full justify-start gap-2 text-left pointer-coarse:min-h-11"
			aria-pressed={on}
			disabled={!!r.why || locked || (full && !on)}
			onclick={r.onpick}
		>
			<Avatar name={r.name} size="xs" />
			<span class="min-w-0 flex-1">
				<span class="block truncate text-sm font-semibold">{r.name}</span>
				<span class="block truncate text-xs muted">{r.why ?? r.detail}</span>
			</span>
			<ChannelIcon channel={r.channel} bare tinted />
			<span
				aria-hidden="true"
				class={[
					'flex size-4 shrink-0 items-center justify-center rounded-full border',
					on ? 'border-blue-600 bg-blue-600 text-white' : 'border-slate-400'
				]}
			>
				{#if on}
					<svg viewBox="0 0 16 16" class="size-3 fill-none stroke-current stroke-2">
						<path d="m4 8.5 2.5 2.5L12 5.5" stroke-linecap="round" stroke-linejoin="round" />
					</svg>
				{/if}
			</span>
		</button>
	</li>
{/snippet}

<main class="h-full overflow-y-auto">
	<div class="mx-auto flex max-w-xl flex-col gap-3 p-3 sm:p-4">
		<div class="flex items-center gap-2">
			<a
				href={resolve('/messages')}
				class="btn-quiet min-h-9 min-w-9 !px-1.5 lg:hidden"
				aria-label="Back to the list"
			>
				<svg
					aria-hidden="true"
					viewBox="0 0 16 16"
					class="size-4 fill-none stroke-current stroke-2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M10 3.5 5.5 8 10 12.5" />
				</svg>
			</a>
			<h1 class="text-base font-extrabold tracking-tight">New message</h1>
		</div>

		<section class="card p-3" aria-label="To">
			<label class="eyebrow" for="new-to">To</label>
			{#if picks.length}
				<ul class="mt-1.5 flex flex-wrap gap-1.5">
					{#each picks as who (who.key)}
						<li>
							<button
								type="button"
								class="btn !min-h-7 pointer-coarse:!min-h-10"
								aria-label="Take out {who.name}"
								disabled={locked}
								onclick={() => pick(who)}
							>
								{who.name} <span aria-hidden="true">×</span>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
			<input
				id="new-to"
				type="search"
				class="mt-1.5 w-full field"
				placeholder={picks.length ? 'Add someone for a group' : 'Search a name, or type a number'}
				autocomplete="off"
				disabled={locked || full}
				bind:value={search}
			/>

			{#if startable && channels.length}
				<div class="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Network">
					<button
						type="button"
						class="toggle disabled:cursor-default disabled:opacity-40"
						aria-pressed={!scope}
						disabled={!!lockedTo || locked}
						onclick={() => chooseChip('')}
					>
						All
					</button>
					{#each channels as there (there.channel)}
						<button
							type="button"
							class="toggle disabled:cursor-default disabled:opacity-40"
							aria-pressed={scope === there.channel}
							disabled={!there.open || (!!lockedTo && lockedTo !== there.channel) || locked}
							title={there.why}
							onclick={() => chooseChip(there.channel)}
						>
							<ChannelIcon channel={there.channel} text={there.channel} bare />
						</button>
					{/each}
				</div>
			{/if}
			{#if lockedTo && picks.length > 0}
				<p class="mt-1.5 text-xs muted">A group stays on one network: {lockedTo}.</p>
			{/if}

			{#if query && !locked}
				{#if chats.length}
					<p class="mt-3 eyebrow">Your chats</p>
					<ul class="mt-1">
						{#each chats as { row, name } (row.conversation.id)}
							<li>
								<a
									class="btn-quiet w-full justify-start gap-2 text-left pointer-coarse:min-h-11"
									href={chatLink(row.conversation)}
								>
									<Avatar {name} size="xs" />
									<span class="min-w-0 flex-1 truncate text-sm font-semibold">{name}</span>
									<ChannelIcon channel={row.conversation.channel} bare tinted />
								</a>
							</li>
						{/each}
					</ul>
				{/if}

				{#if contactRows.length}
					<p class="mt-3 eyebrow">Contacts</p>
					<ul class="mt-1">
						{#each contactRows as { who, there } (who.id + there.channel)}
							{@const made = contactPick(who, there)}
							{@render row({
								...made,
								why: unwanted(who) ? 'Do not contact' : undefined,
								onpick: () => pick(made)
							})}
						{/each}
					</ul>
				{/if}

				{#if scoped?.open}
					{#if networkRows.length}
						<p class="mt-3 eyebrow">On {scoped.channel}</p>
						<ul class="mt-1">
							{#each networkRows as who ((who.phone ?? who.username)!.toLowerCase())}
								{@const made = foundPick(who, scoped)}
								{@render row({ ...made, why: who.refused, onpick: () => pick(made) })}
							{/each}
						</ul>
					{:else if finding}
						<p class="mt-3 text-xs muted">Searching {scoped.channel}…</p>
					{:else if found?.of === scoped.accountId && !contactRows.length && !chats.length}
						<p class="mt-3 text-xs muted">
							{found.searched
								? `No one found on ${scoped.channel}. A full number finds someone too.`
								: `${scoped.channel} cannot be searched from here. Type a full number.`}
						</p>
					{/if}
				{:else if !scope && channels.some((c) => c.open && c.finds)}
					<p class="mt-3 text-xs muted">
						Pick a network to search it for people who are not in your contacts, or to use a number.
					</p>
				{:else if !contactRows.length && !chats.length}
					<p class="mt-3 text-xs muted">No contact by that name.</p>
				{/if}
			{/if}
		</section>

		{#if failed}
			<p class="text-xs muted" role="alert">Could not ask which channels there are. Try again.</p>
		{:else if startable && !startable.sending}
			<p class="card-subtle p-3 text-xs">
				Sending is off, or nothing is connected.
				<a class="font-semibold underline" href={resolve('/settings/channels')}>
					Settings → Channels
				</a>
			</p>
		{:else if startable && elsewhere.length}
			<p class="text-xs muted">
				For {elsewhere.join(', ')}, start the chat in that app. It will show up here.
			</p>
		{/if}

		{#if chosen && picks.length}
			{#if existing}
				<a class="btn-primary min-h-9 justify-center" href={chatHref(existing)}>
					Open your chat on {chosen.channel}
				</a>
			{:else}
				{#if group && NEW_CHAT[chosen.channel]!.title !== 'none'}
					<label class="card p-3">
						<span class="eyebrow">Group name</span>
						<input class="mt-1.5 w-full field" disabled={locked} bind:value={title} />
						{#if wrong && (title || text)}<span class="mt-1 block text-xs muted">{wrong}</span>{/if}
					</label>
				{/if}
				<section class="card p-3" aria-label="Who will be in it">
					<p class="eyebrow">{group ? 'New group with' : 'New chat with'}</p>
					<ul class="mt-1.5 space-y-1 text-xs">
						{#each picks as who (who.key)}
							<li class="flex justify-between gap-2">
								<span class="truncate font-semibold">{who.name}</span>
								<span class="muted">{who.detail}</span>
							</li>
						{/each}
						{#if group}<li class="muted">And you.</li>{/if}
					</ul>
					{#if picks.some((p) => !p.personId)}
						<p class="mt-1.5 text-xs muted">Not in your contacts yet. Link them after it starts.</p>
					{/if}
				</section>
				{#if problem}<p class="text-xs muted" role="alert">{problem}</p>{/if}
				<textarea
					class="w-full field"
					rows="4"
					aria-label="First message"
					placeholder="Your first message"
					bind:value={text}></textarea>
			{/if}
		{/if}

		{#if said}
			<p class="card-subtle p-3 text-xs" role="alert">
				{said}
				{#if opened}
					<a class="font-semibold underline" href={chatHref(opened)}>Open the chat</a>
				{/if}
			</p>
		{/if}

		{#if chosen && picks.length && !existing}
			<button
				type="button"
				class={[
					'btn min-h-10 justify-center border-transparent',
					channelSend(chosen.channel).solid
				]}
				disabled={!ready}
				onclick={send}
			>
				<ChannelIcon
					channel={chosen.channel}
					text={busy ? 'Sending…' : `Send on ${chosen.channel}`}
					bare
				/>
			</button>
		{/if}
	</div>
</main>

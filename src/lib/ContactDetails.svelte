<!--
	The fields shared with Google Contacts.
	Read-first layout with clickable tel:/mailto:/https:/Maps links and one-click copy;
	Edit button reveals the full Google-synced form cleanly on demand.
-->
<script lang="ts">
	import CopyButton from '#lib/CopyButton.svelte';
	import { mapsUrl, safeHttpUrl } from '#lib/linkify.ts';
	import RichText from '#lib/RichText.svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import type { Labelled } from '#lib/contact.ts';
	import { person } from '#lib/store.svelte.ts';
	import { sync } from '#lib/sync.svelte.ts';
	import type { Person } from '#lib/types.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { who }: { who: Person } = $props();

	let editing = $state(false);
	let showSaved = $state(false);
	let phone = $state('');
	let email = $state('');
	let website = $state('');

	type ContactSnapshot = Pick<
		Person,
		'name' | 'nickname' | 'labels' | 'organizations' | 'phones' | 'emails' | 'urls' | 'googleNote'
	>;
	let snapshot: ContactSnapshot | null = null;

	let lastSeenSavedAt = sync.savedAt;
	$effect(() => {
		if (sync.savedAt > lastSeenSavedAt) {
			lastSeenSavedAt = sync.savedAt;
			showSaved = true;
			const t = setTimeout(() => (showSaved = false), 2000);
			return () => clearTimeout(t);
		}
	});

	function startEdit() {
		snapshot = structuredClone({
			name: { ...who.name },
			nickname: who.nickname,
			labels: [...who.labels],
			organizations: who.organizations.map((o) => ({ ...o })),
			phones: who.phones.map((p) => ({ ...p })),
			emails: who.emails.map((e) => ({ ...e })),
			urls: who.urls.map((u) => ({ ...u })),
			googleNote: who.googleNote
		});
		editing = true;
	}

	function cancelEdit() {
		if (snapshot) {
			who.name = snapshot.name;
			who.nickname = snapshot.nickname;
			who.labels = snapshot.labels;
			who.organizations = snapshot.organizations;
			who.phones = snapshot.phones;
			who.emails = snapshot.emails;
			who.urls = snapshot.urls;
			who.googleNote = snapshot.googleNote;
			snapshot = null;
		}
		phone = '';
		email = '';
		website = '';
		editing = false;
	}

	function finishEdit() {
		snapshot = null;
		editing = false;
	}

	function setOrganization(key: 'name' | 'title', value: string) {
		if (!who.organizations.length) who.organizations.push({});
		who.organizations[0][key] = value || undefined;
		// Avoid leaving empty `{}` entries when both fields are cleared.
		const first = who.organizations[0];
		if (!first.name && !first.title && !first.department) who.organizations.shift();
	}

	function remove(key: 'phones' | 'emails' | 'urls', index: number) {
		const id = who.id;
		const [item] = who[key].splice(index, 1);
		offerUndo(`${item.value} removed`, () => person(id)?.[key].splice(index, 0, item));
	}

	function add(event: SubmitEvent, list: Labelled[], value: string) {
		event.preventDefault();
		if (value.trim()) list.push({ value: value.trim(), primary: !list.length });
	}

	const org = $derived(who.organizations[0]);
	const hasAnyDetails = $derived(
		!!who.nickname ||
			!!org?.name ||
			!!org?.title ||
			who.labels.length > 0 ||
			who.phones.length > 0 ||
			who.emails.length > 0 ||
			who.urls.length > 0 ||
			who.addresses.length > 0 ||
			!!who.googleNote?.trim()
	);
</script>

<SectionCard
	title="Contact details"
	subtitle={sync.google ? 'Synced two-way with Google Contacts' : undefined}
>
	{#snippet actions()}
		{#if editing}
			{#if sync.saving}
				<span class="mr-1 text-[11px] font-medium muted" role="status">Saving…</span>
			{:else if showSaved}
				<span
					class="mr-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400"
					role="status"
				>
					Saved
				</span>
			{/if}
			<button type="button" class="btn-quiet min-h-7 pointer-coarse:min-h-10" onclick={cancelEdit}>
				Cancel
			</button>
			<button
				type="button"
				class="btn-primary min-h-7 pointer-coarse:min-h-10"
				onclick={finishEdit}
			>
				Done
			</button>
		{:else}
			<button type="button" class="btn-quiet min-h-7 pointer-coarse:min-h-10" onclick={startEdit}>
				Edit
			</button>
		{/if}
	{/snippet}

	{#if !editing}
		{#if !hasAnyDetails}
			<div class="flex items-center justify-between gap-2 text-xs muted">
				<span>No phone, email, or organization details saved yet.</span>
				<button type="button" class="btn min-h-7 pointer-coarse:min-h-10" onclick={startEdit}>
					Add
				</button>
			</div>
		{:else}
			<dl class="space-y-3 text-xs">
				{#if org?.title || org?.name || who.nickname}
					<div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
						{#if org?.title || org?.name}
							<span class="text-sm font-semibold">
								{[org.title, org.name].filter(Boolean).join(' · ')}
							</span>
						{/if}
						{#if who.nickname}
							<span class="pill-clause">aka {who.nickname}</span>
						{/if}
					</div>
				{/if}

				{#if who.labels.length}
					<div class="flex flex-wrap gap-1">
						{#each who.labels as label (label)}
							<span class="pill-clause text-[11px]">{label}</span>
						{/each}
					</div>
				{/if}

				{#if who.phones.length}
					<div>
						<dt class="eyebrow">Phone</dt>
						<dd class="mt-1 space-y-1">
							{#each who.phones as item, i (i)}
								<div class="flex items-center gap-2">
									<a
										href="tel:{item.e164 ?? item.value}"
										class="min-w-0 truncate text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
									>
										{item.value}
									</a>
									{#if item.type}<span class="text-[11px] muted">{item.type}</span>{/if}
									<CopyButton value={item.value} label="Copy phone" compact class="ml-auto" />
								</div>
							{/each}
						</dd>
					</div>
				{/if}

				{#if who.emails.length}
					<div>
						<dt class="eyebrow">Email</dt>
						<dd class="mt-1 space-y-1">
							{#each who.emails as item, i (i)}
								<div class="flex items-center gap-2">
									<a
										href="mailto:{item.value}"
										class="min-w-0 truncate text-sm font-medium text-blue-600 hover:underline dark:text-blue-400"
									>
										{item.value}
									</a>
									{#if item.type}<span class="text-[11px] muted">{item.type}</span>{/if}
									<CopyButton value={item.value} label="Copy email" compact class="ml-auto" />
								</div>
							{/each}
						</dd>
					</div>
				{/if}

				{#if who.urls.length}
					<div>
						<dt class="eyebrow">Websites</dt>
						<dd class="mt-1 space-y-1">
							{#each who.urls as item, i (i)}
								{@const href = safeHttpUrl(item.value, true)}
								<div class="flex items-center gap-2">
									{#if href}
										<a
											{href}
											target="_blank"
											rel="noopener noreferrer nofollow"
											class="min-w-0 truncate text-sm font-medium text-blue-600 underline decoration-blue-500/40 underline-offset-2 hover:decoration-blue-500 dark:text-blue-400"
										>
											{item.value}
										</a>
									{:else}
										<span class="min-w-0 truncate text-sm">{item.value}</span>
									{/if}
									{#if item.type}<span class="text-[11px] muted">{item.type}</span>{/if}
									<CopyButton value={item.value} label="Copy link" compact class="ml-auto" />
								</div>
							{/each}
						</dd>
					</div>
				{/if}

				{#if who.addresses.length}
					<div>
						<dt class="eyebrow">Addresses</dt>
						<dd class="mt-1 space-y-1.5">
							{#each who.addresses as addr, i (i)}
								<div class="flex items-start gap-2">
									<a
										href={mapsUrl(addr.formatted)}
										target="_blank"
										rel="noopener noreferrer nofollow"
										class="min-w-0 flex-1 text-sm whitespace-pre-wrap text-blue-600 hover:underline dark:text-blue-400"
									>
										{addr.formatted}
									</a>
									{#if addr.type}<span class="shrink-0 text-[11px] muted">{addr.type}</span>{/if}
									<CopyButton value={addr.formatted} label="Copy address" compact />
								</div>
							{/each}
						</dd>
					</div>
				{/if}

				{#if who.googleNote?.trim()}
					<div class="border-t border-hairline pt-2.5">
						<dt class="eyebrow">Google Contacts note</dt>
						<dd class="mt-1 text-xs leading-relaxed">
							<RichText text={who.googleNote} compactUrls />
						</dd>
					</div>
				{/if}
			</dl>
		{/if}
	{:else}
		<!-- Full Google-synced edit form (autosaves automatically; Cancel restores snapshot) -->
		<div class="space-y-3">
			<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
				<label class="grid gap-1 text-xs font-semibold">
					First name
					<input class="w-full field !py-1" bind:value={who.name.given} />
				</label>
				<label class="grid gap-1 text-xs font-semibold">
					Last name
					<input class="w-full field !py-1" bind:value={who.name.family} />
				</label>
				<label class="grid gap-1 text-xs font-semibold">
					Nickname
					<input class="w-full field !py-1" bind:value={who.nickname} />
				</label>
				<label class="grid gap-1 text-xs font-semibold">
					Labels (comma separated)
					<input
						class="w-full field !py-1"
						value={who.labels.join(', ')}
						onchange={(e) => {
							who.labels = e.currentTarget.value
								.split(',')
								.map((l) => l.trim())
								.filter(Boolean);
						}}
					/>
				</label>
				<label class="grid gap-1 text-xs font-semibold">
					Company
					<input
						class="w-full field !py-1"
						value={who.organizations[0]?.name ?? ''}
						onchange={(e) => setOrganization('name', e.currentTarget.value.trim())}
					/>
				</label>
				<label class="grid gap-1 text-xs font-semibold">
					Job title
					<input
						class="w-full field !py-1"
						value={who.organizations[0]?.title ?? ''}
						onchange={(e) => setOrganization('title', e.currentTarget.value.trim())}
					/>
				</label>
			</div>

			{#snippet editableList(title: string, list: Labelled[], onremove: (index: number) => void)}
				<div class="space-y-1">
					<h3 class="eyebrow">{title}</h3>
					<ul class="divide-y divide-slate-200/70 dark:divide-slate-800/80">
						{#each list as item, index (index)}
							<li class="flex items-center justify-between gap-2 py-1 text-xs">
								<span class="min-w-0 break-all">
									{item.value}
									{#if item.type}<span class="ml-1 muted">{item.type}</span>{/if}
								</span>
								<button
									type="button"
									class="btn-quiet min-h-7 px-2 pointer-coarse:min-h-10"
									onclick={() => onremove(index)}
								>
									Remove
								</button>
							</li>
						{/each}
					</ul>
				</div>
			{/snippet}

			{@render editableList('Phone', who.phones, (i) => remove('phones', i))}
			<form
				class="flex gap-1.5"
				onsubmit={(e) => {
					add(e, who.phones, phone);
					phone = '';
				}}
			>
				<input
					class="min-w-0 flex-1 field !py-1"
					type="tel"
					bind:value={phone}
					aria-label="Add phone"
					placeholder="Add phone number"
				/>
				<button class="btn-primary !min-h-8" disabled={!phone.trim()}>Add</button>
			</form>

			{@render editableList('Email', who.emails, (i) => remove('emails', i))}
			<form
				class="flex gap-1.5"
				onsubmit={(e) => {
					add(e, who.emails, email);
					email = '';
				}}
			>
				<input
					class="min-w-0 flex-1 field !py-1"
					type="email"
					bind:value={email}
					aria-label="Add email"
					placeholder="Add email address"
				/>
				<button class="btn-primary !min-h-8" disabled={!email.trim()}>Add</button>
			</form>

			{@render editableList('Websites', who.urls, (i) => remove('urls', i))}
			<form
				class="flex gap-1.5"
				onsubmit={(e) => {
					add(e, who.urls, website);
					website = '';
				}}
			>
				<input
					class="min-w-0 flex-1 field !py-1"
					type="url"
					bind:value={website}
					aria-label="Add website"
					placeholder="https://example.com"
				/>
				<button class="btn-primary !min-h-8" disabled={!website.trim()}>Add</button>
			</form>

			<label class="grid gap-1 text-xs font-semibold">
				Note in Google Contacts
				<textarea class="w-full field font-normal" rows="3" bind:value={who.googleNote}></textarea>
			</label>
		</div>
	{/if}
</SectionCard>

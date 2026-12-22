<!-- A CardDAV address book: connect, preview, sync both ways, and "Same person?". -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { ago } from '#lib/rules.ts';
	import type { Report } from '#lib/contacts-sync.ts';

	type Connection = {
		url: string;
		username: string;
		enabled: boolean;
		lastRunAt: Date | null;
		lastError: string | null;
		report: Report | null;
	};

	let {
		connection,
		problem,
		practice
	}: { connection: Connection | undefined; problem?: string; practice: boolean } = $props();

	let working = $state(false);
	let confirming = $state(false);

	const submit = () => {
		working = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			working = false;
			confirming = false;
		};
	};

	const report = $derived(connection?.report);
	const lines = $derived(
		report && connection
			? (connection.enabled
					? [
							[report.added, 'added here'],
							[report.linked, 'matched'],
							[report.updatedHere, 'updated here'],
							[report.updatedThere, 'updated in the address book'],
							[report.created, 'added to the address book'],
							[report.archived, 'archived here'],
							[report.failed, 'could not be synced']
						]
					: [
							[report.added, 'contacts will be added here'],
							[report.linked, 'people match a contact'],
							[report.updatedHere, 'people will be updated here'],
							[report.updatedThere, 'contacts will be updated there'],
							[report.created, 'people will be added there'],
							[report.archived, 'people will be archived here']
						]
				).filter(([count]) => count)
			: []
	);
</script>

{#if practice}
	<p class="text-xs muted">Paused with practice data.</p>
{:else if !connection}
	<p class="text-xs leading-relaxed">
		Sync both ways with Nextcloud, Radicale, Fastmail, iCloud and others. Tiers and notes stay here.
		Nothing changes until you have seen a preview.
	</p>
	<form method="post" action="?/carddavConnect" use:enhance={submit} class="mt-3 space-y-2">
		<label class="block text-xs font-semibold">
			Address
			<input class="mt-1 block w-full field" name="url" autocapitalize="none" required />
		</label>
		<div class="grid grid-cols-1 gap-2 sm:grid-cols-2">
			<label class="block text-xs font-semibold">
				User name
				<input
					class="mt-1 block w-full field"
					name="username"
					autocomplete="off"
					autocapitalize="none"
					required
				/>
			</label>
			<label class="block text-xs font-semibold">
				Password
				<input
					class="mt-1 block w-full field"
					type="password"
					name="password"
					autocomplete="off"
					required
				/>
			</label>
		</div>
		<p class="text-xs muted">Use an app password if your provider offers one.</p>
		{#if problem}
			<p role="alert" class="text-xs font-semibold text-rose-700 dark:text-rose-300">{problem}</p>
		{/if}
		<button class="btn-primary" disabled={working}>Connect</button>
		<span class="text-xs muted" role="status">{working ? 'Working…' : ''}</span>
	</form>
{:else}
	{#if connection.lastError}
		<p
			role="alert"
			class="mb-3 rounded-xl bg-amber-400 px-3.5 py-2.5 text-xs font-semibold text-slate-950"
		>
			{connection.lastError}
		</p>
	{/if}

	<p class="eyebrow">{connection.enabled ? 'Syncing' : 'Preview'}</p>
	<p class="text-xs break-words muted">{connection.username} · {connection.url}</p>
	<p class="mt-1 text-xs muted">
		{#if !connection.enabled}
			Nothing has changed yet, here or there.
		{:else if connection.lastRunAt}
			Last checked {ago(connection.lastRunAt, new Date())}. Checks every 5 minutes and after you
			edit.
		{:else}
			Not checked yet.
		{/if}
	</p>

	<ul class="mt-3 space-y-1 text-xs">
		{#each lines as [count, label] (label)}
			<li>
				<span class="inline-block min-w-10 font-bold tabular-nums">{count}</span>
				{label}
			</li>
		{:else}
			{#if report}<li class="muted">Everything is up to date.</li>{/if}
		{/each}
	</ul>

	{#if !connection.enabled}
		<p class="mt-3 text-xs">Before you start, keep a copy of that address book as a backup.</p>
	{/if}

	<form method="post" use:enhance={submit} class="mt-3 flex flex-wrap items-center gap-2">
		{#if connection.enabled}
			<button class="btn-primary" formaction="?/carddavSync" disabled={working}>Sync now</button>
		{:else}
			<button class="btn-primary" formaction="?/carddavStart" disabled={working || !report}>
				Start syncing
			</button>
			<button class="btn" formaction="?/carddavPreview" disabled={working}>Check again</button>
		{/if}
		{#if confirming}
			<span class="text-xs font-medium">Stop syncing with this address book?</span>
			<button class="btn" formaction="?/carddavDisconnect" disabled={working}>
				Yes, disconnect
			</button>
			<button type="button" class="btn-quiet" onclick={() => (confirming = false)}>Cancel</button>
		{:else}
			<button type="button" class="btn-quiet" onclick={() => (confirming = true)}>
				Disconnect
			</button>
		{/if}
		<span class="text-xs muted" role="status">{working ? 'Working…' : ''}</span>
	</form>

	{#if report?.ask.length}
		<div class="mt-3 border-t border-hairline pt-3">
			<p class="eyebrow">Same person? ({report.ask.length})</p>
			<p class="mt-0.5 text-xs muted">Both are left alone until you say.</p>
			<ul class="mt-1 divide-y divide-slate-200/70 dark:divide-slate-800/80">
				{#each report.ask.slice(0, 5) as q (q.personId)}
					<li class="flex flex-wrap items-center gap-2 py-2.5">
						<span class="min-w-0 flex-1">
							<span class="block text-sm font-semibold">{q.person}</span>
							<span class="block text-xs break-words muted">
								In the address book: {q.contact}{q.hint ? ` · ${q.hint}` : ''}
							</span>
						</span>
						<form method="post" action="?/carddavAnswer" use:enhance={submit} class="flex gap-1.5">
							<input type="hidden" name="personId" value={q.personId} />
							<button
								class="btn-primary !min-h-7"
								name="choice"
								value={q.externalId}
								disabled={working}
							>
								Same
							</button>
							<button class="btn !min-h-7" name="choice" value="new" disabled={working}>
								Different
							</button>
						</form>
					</li>
				{/each}
			</ul>
		</div>
	{/if}
{/if}

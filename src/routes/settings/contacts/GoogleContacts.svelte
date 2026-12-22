<!-- Google Contacts: connect, preview, sync both ways, and "Same person?". -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import CopyButton from '#lib/CopyButton.svelte';
	import { ago } from '#lib/rules.ts';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const connection = $derived(data.connection);
	const report = $derived(connection?.report);
	let working = $state(false);
	let confirmingDisconnect = $state(false);

	const submit = () => {
		working = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			working = false;
		};
	};

	const lines = $derived(
		report && connection
			? (connection.enabled
					? [
							[report.added, 'added here'],
							[report.linked, 'matched'],
							[report.updatedHere, 'updated here'],
							[report.updatedThere, 'updated in Google'],
							[report.created, 'added to Google'],
							[report.archived, 'archived here'],
							[report.failed, 'could not be synced']
						]
					: [
							[report.added, 'contacts will be added here'],
							[report.linked, 'people match a contact'],
							[report.updatedHere, 'people will be updated here'],
							[report.updatedThere, 'contacts will be updated in Google'],
							[report.created, 'people will be added to Google'],
							[report.archived, 'people will be archived here']
						]
				).filter(([count]) => count)
			: []
	);
</script>

{#if !data.configured}
	{#if data.sample}
		<p class="text-xs leading-relaxed muted">
			Paused while practice data is showing. Nothing here touches your Google account.
		</p>
		<div class="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
			<div class="card-subtle p-3">
				<p class="eyebrow">Synced with Google</p>
				<ul class="mt-1.5 space-y-1 text-xs text-slate-700 dark:text-slate-300">
					<li>Names, nicknames, and company details</li>
					<li>Phone numbers, emails, websites, and addresses</li>
					<li>Birthdays, Google labels, and contact notes</li>
				</ul>
			</div>
			<div class="card-subtle p-3">
				<p class="eyebrow">Stays private here</p>
				<ul class="mt-1.5 space-y-1 text-xs text-slate-700 dark:text-slate-300">
					<li>Relationship tiers and preferred channels</li>
					<li>Private notes, tasks, and message history</li>
					<li>Do-not-contact and never-needs-reply rules</li>
				</ul>
			</div>
		</div>
	{:else}
		<p class="text-xs leading-relaxed">
			Add <code class="rounded bg-slate-500/10 px-1 py-0.5">GOOGLE_CLIENT_ID</code> and
			<code class="rounded bg-slate-500/10 px-1 py-0.5">GOOGLE_CLIENT_SECRET</code>, then restart.
			Steps are in
			<code class="rounded bg-slate-500/10 px-1 py-0.5">docs/GOOGLE_SYNC.md</code>.
		</p>
		<div class="mt-3 flex items-center gap-2 card-subtle p-2.5">
			<div class="min-w-0 flex-1">
				<p class="eyebrow">Redirect URI</p>
				<p class="mt-0.5 font-mono text-xs break-all select-all">{data.redirectUri}</p>
			</div>
			<CopyButton value={data.redirectUri} label="Copy URI" />
		</div>
	{/if}
{:else if !connection}
	<p class="text-xs leading-relaxed">
		Google Contacts becomes the main record. Edits go both ways. Tiers and notes stay here.
	</p>
	<p class="mt-1 text-xs muted">Nothing changes until you have seen a preview.</p>
	<form method="post" action="?/connect">
		<button class="mt-3 btn-primary">Connect Google Contacts</button>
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
	{#if connection.enabled}
		<p class="text-xs muted">
			{connection.lastRunAt
				? `Last checked ${ago(connection.lastRunAt, new Date())}.`
				: 'Not checked yet.'}
			Checks every 5 minutes and after you edit.
		</p>
	{:else}
		<p class="text-xs muted">Nothing has changed yet, here or in Google.</p>
	{/if}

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
		<p class="mt-3 text-xs">
			Before you start, export your contacts from Google Contacts as a backup.
		</p>
	{/if}

	<form method="post" use:enhance={submit} class="mt-3 flex flex-wrap items-center gap-2">
		{#if connection.enabled}
			<button class="btn-primary" formaction="?/sync" disabled={working}>Sync now</button>
		{:else}
			<button class="btn-primary" formaction="?/start" disabled={working || !report}>
				Start syncing
			</button>
			<button class="btn" formaction="?/preview" disabled={working}>Check again</button>
		{/if}
		{#if confirmingDisconnect}
			<div
				class="flex flex-wrap items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/8 px-2.5 py-1.5"
			>
				<span class="text-xs font-medium text-rose-800 dark:text-rose-200">
					Stop syncing with Google?
				</span>
				<button
					class="inline-flex min-h-7 cursor-pointer items-center rounded-md bg-rose-600 px-2.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:opacity-40"
					formaction="?/disconnect"
					disabled={working}
				>
					Yes, disconnect
				</button>
				<button
					type="button"
					class="btn-quiet min-h-7 px-2"
					disabled={working}
					onclick={() => (confirmingDisconnect = false)}
				>
					Cancel
				</button>
			</div>
		{:else}
			<button
				type="button"
				class="btn-quiet"
				disabled={working}
				onclick={() => (confirmingDisconnect = true)}
			>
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
							<span class="block text-xs break-all muted">
								In Google: {q.contact}{q.hint ? ` · ${q.hint}` : ''}
							</span>
						</span>
						<form method="post" action="?/answer" use:enhance={submit} class="flex gap-1.5">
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

<!-- Contacts as files: vCard import with a preview and "Same person?", and export. -->
<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import type { Report } from '#lib/contacts-sync.ts';

	type Result = {
		fileProblem?: string;
		file?: { preview: boolean; report: Report };
	} | null;

	let { form, practice }: { form: Result; practice: boolean } = $props();

	let chosen = $state(false);
	let working = $state(false);
	/** What the last answer was for; choosing another file sets it aside. */
	let stale = $state(false);

	const result = $derived(stale ? undefined : form?.file);
	const lines = $derived(
		result
			? (
					[
						[result.report.added, result.preview ? 'contacts will be added' : 'contacts added'],
						[result.report.linked, result.preview ? 'match someone here' : 'matched'],
						[
							result.report.updatedHere,
							result.preview ? 'people will gain details' : 'people gained details'
						],
						[result.report.failed, 'could not be read']
					] as const
				).filter(([count]) => count)
			: []
	);

	const submit = () => {
		working = true;
		stale = false;
		return async ({ update }: { update: (o: { reset: boolean }) => Promise<void> }) => {
			// The chosen file has to stay for the next step.
			await update({ reset: false });
			working = false;
		};
	};
</script>

<div>
	<p class="eyebrow">Import</p>
	<p class="mt-1 text-xs leading-relaxed">
		Bring in a <code class="code-inline">.vcf</code> file from a phone or another address book. It only
		fills gaps: nothing already here is overwritten.
	</p>

	{#if practice}
		<p class="mt-2 text-xs muted">Importing is off with practice data.</p>
	{:else}
		<form
			method="post"
			enctype="multipart/form-data"
			action="?/vcardPreview"
			use:enhance={submit}
			class="mt-3 space-y-3"
		>
			<input
				class="block w-full text-xs file:mr-2 file:btn"
				type="file"
				name="file"
				accept=".vcf,text/vcard,text/x-vcard"
				aria-label="vCard file"
				required
				onchange={(event) => {
					chosen = !!event.currentTarget.files?.length;
					stale = true;
				}}
			/>

			{#if form?.fileProblem && !stale}
				<p role="alert" class="text-xs font-semibold text-rose-700 dark:text-rose-300">
					{form.fileProblem}
				</p>
			{/if}

			{#if result}
				<div role="status">
					<p class="eyebrow">{result.preview ? 'Preview' : 'Imported'}</p>
					<ul class="mt-1 space-y-1 text-xs">
						{#each lines as [count, label] (label)}
							<li>
								<span class="inline-block min-w-10 font-bold tabular-nums">{count}</span>
								{label}
							</li>
						{:else}
							<li class="muted">Nothing new in this file.</li>
						{/each}
					</ul>
				</div>

				{#if result.report.ask.length}
					<div>
						<p class="eyebrow">Same person?</p>
						<p class="mt-0.5 text-xs muted">Both are left alone until you say.</p>
						<ul class="mt-1 divide-y divide-slate-200/70 dark:divide-slate-800/80">
							{#each result.report.ask.slice(0, 20) as q (q.personId)}
								<li class="flex flex-wrap items-center gap-2 py-2">
									<span class="min-w-0 flex-1">
										<span class="block text-sm font-semibold">{q.person}</span>
										<span class="block text-xs break-words muted">
											In the file: {q.contact}{q.hint ? ` · ${q.hint}` : ''}
										</span>
									</span>
									<span class="flex gap-3 text-xs">
										<label class="flex min-h-7 items-center gap-1 pointer-coarse:min-h-10">
											<input type="radio" name="same:{q.personId}" value={q.externalId} />
											Same
										</label>
										<label class="flex min-h-7 items-center gap-1 pointer-coarse:min-h-10">
											<input type="radio" name="same:{q.personId}" value="new" />
											Different
										</label>
									</span>
								</li>
							{/each}
						</ul>
					</div>
				{/if}
			{/if}

			<div class="flex flex-wrap items-center gap-2">
				{#if result && (result.preview || result.report.ask.length)}
					<button class="btn-primary" formaction="?/vcardImport" disabled={working}>Import</button>
					<button class="btn" disabled={working}>Check again</button>
				{:else}
					<button class="btn-primary" disabled={working || !chosen}>Preview</button>
				{/if}
				<span class="text-xs muted" role="status">{working ? 'Working…' : ''}</span>
			</div>
		</form>
	{/if}

	<div class="mt-3 border-t border-hairline pt-3">
		<p class="eyebrow">Export all contacts</p>
		<div class="mt-1.5 flex flex-wrap gap-2">
			<a class="btn" href={resolve('/settings/contacts/export')} download data-sveltekit-reload>
				Export vCard
			</a>
			<a
				class="btn"
				href="{resolve('/settings/contacts/export')}?format=csv"
				download
				data-sveltekit-reload
			>
				Export CSV
			</a>
		</div>
		<p class="mt-1 text-xs muted">Tiers, notes and chat rules are not in either file.</p>
	</div>
</div>

<script lang="ts">
	import { enhance } from '$app/forms';
	import { untrack } from 'svelte';
	import SectionCard from '#lib/SectionCard.svelte';
	import { TIER_DOT } from '#lib/style.ts';
	import { TIER_COLORS, type TierDef, type TierSettings } from '#lib/tiers.ts';

	type Result = {
		tierProblem?: string;
		tiersSaved?: { movedPeople: number; changedRules: number };
	} | null;

	let {
		settings,
		used,
		form
	}: { settings: TierSettings; used: Record<string, number>; form: Result } = $props();

	/** `was` is the saved name, so a rename can take its people with it. */
	type Row = TierDef & { key: number; was?: string };
	type Removed = { row: Row; at: number; to: number };

	let nextKey = 0;
	let rows = $state<Row[]>([]);
	let removed = $state<Removed[]>([]);
	let imported = $state(0);
	let added = $state(0);
	let working = $state(false);

	function start(settings: TierSettings) {
		rows = settings.tiers.map((t) => ({ ...t, key: ++nextKey, was: t.name }));
		removed = [];
		const keyOf = (name: string) => rows.find((r) => r.was === name)?.key ?? rows[0].key;
		imported = keyOf(settings.imported);
		added = keyOf(settings.added);
	}
	untrack(() => start(settings));

	const nameOf = (key: number) => rows.find((r) => r.key === key)?.name.trim() ?? '';

	const payload = $derived.by(() => {
		const moves: Record<string, string> = {};
		for (const r of rows) if (r.was && r.was !== r.name.trim()) moves[r.was] = r.name.trim();
		for (const { row, to } of removed) if (row.was) moves[row.was] = nameOf(to);
		return JSON.stringify({
			settings: {
				tiers: rows.map((r) => ({
					name: r.name.trim(),
					description: r.description.trim(),
					color: r.color,
					close: r.close
				})),
				imported: nameOf(imported),
				added: nameOf(added)
			},
			moves
		});
	});

	function move(at: number, by: number) {
		const [row] = rows.splice(at, 1);
		rows.splice(at + by, 0, row);
	}

	function remove(at: number) {
		const [row] = rows.splice(at, 1);
		const to = rows[Math.min(at, rows.length - 1)].key;
		// Anything that was headed for the removed tier now goes where it goes.
		for (const r of removed) if (r.to === row.key) r.to = to;
		if (imported === row.key) imported = to;
		if (added === row.key) added = to;
		if (row.was) removed.push({ row, at, to });
	}

	function keep(index: number) {
		const [{ row, at }] = removed.splice(index, 1);
		rows.splice(Math.min(at, rows.length), 0, row);
	}

	function add() {
		rows.push({
			key: ++nextKey,
			name: '',
			description: '',
			color: 'violet',
			close: false
		});
	}

	const submit = () => {
		working = true;
		return async ({
			result,
			update
		}: {
			result: { type: string };
			update: (o: { reset: boolean }) => Promise<void>;
		}) => {
			await update({ reset: false });
			// Only after a save: a refused one keeps what you typed.
			if (result.type === 'success') start(settings);
			working = false;
		};
	};
</script>

<div class="space-y-3" id="tiers">
	<div>
		<h3 class="text-base font-extrabold tracking-tight">Tiers</h3>
		<p class="mt-1 text-xs leading-relaxed muted">
			Closest first. Rules use the order to pick who comes first, and agents read the descriptions
			when they suggest a tier.
		</p>
	</div>

	{#if form?.tierProblem}
		<p
			role="alert"
			class="rounded-lg bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 ring-1 ring-rose-500/20 dark:text-rose-300"
		>
			{form.tierProblem}
		</p>
	{:else if form?.tiersSaved}
		<p
			role="status"
			class="rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-800 ring-1 ring-emerald-500/20 dark:text-emerald-300"
		>
			Saved.
			{#if form.tiersSaved.movedPeople}
				Moved {form.tiersSaved.movedPeople}
				{form.tiersSaved.movedPeople === 1 ? 'person' : 'people'}.
			{/if}
			{#if form.tiersSaved.changedRules}
				Updated {form.tiersSaved.changedRules}
				{form.tiersSaved.changedRules === 1 ? 'rule' : 'rules'}.
			{/if}
		</p>
	{/if}

	<div class="space-y-1.5">
		{#each rows as row, at (row.key)}
			<div class="space-y-1.5 card p-2.5">
				<div class="flex items-center gap-1.5">
					<span aria-hidden="true" class="size-2.5 shrink-0 rounded-full {TIER_DOT[row.color]}"
					></span>
					<input
						class="min-w-0 flex-1 field font-semibold"
						aria-label="Tier name"
						placeholder="Tier name"
						maxlength="40"
						bind:value={row.name}
					/>
					<select class="field !py-1 text-xs" aria-label="Colour" bind:value={row.color}>
						{#each TIER_COLORS as c (c)}<option value={c}>{c}</option>{/each}
					</select>
					<button
						type="button"
						class="btn-quiet !min-h-8 !px-2"
						aria-label="Move {row.name || 'tier'} closer"
						disabled={at === 0}
						onclick={() => move(at, -1)}
					>
						↑
					</button>
					<button
						type="button"
						class="btn-quiet !min-h-8 !px-2"
						aria-label="Move {row.name || 'tier'} further"
						disabled={at === rows.length - 1}
						onclick={() => move(at, 1)}
					>
						↓
					</button>
					<button
						type="button"
						class="btn-quiet !min-h-8 !px-2"
						aria-label="Remove {row.name || 'tier'}"
						disabled={rows.length === 1}
						onclick={() => remove(at)}
					>
						✕
					</button>
				</div>
				<textarea
					class="field-sizing-content min-h-0 w-full field text-xs"
					aria-label="What {row.name || 'this tier'} means"
					placeholder="Who belongs here, and how you want to treat them"
					rows="1"
					maxlength="500"
					bind:value={row.description}></textarea>
				<div class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
					<label class="flex items-center gap-1.5 pointer-coarse:min-h-11">
						<input type="checkbox" bind:checked={row.close} />
						Hide "Never needs a reply" button
					</label>
					{#if row.was && used[row.was]}
						<span class="ml-auto muted">
							{used[row.was]}
							{used[row.was] === 1 ? 'person' : 'people'}
						</span>
					{/if}
				</div>
			</div>
		{/each}
	</div>

	{#each removed as item, index (item.row.key)}
		<div class="flex flex-wrap items-center gap-2 card-subtle px-3 py-2 text-xs">
			<span class="font-semibold">Removing {item.row.was}.</span>
			<label class="flex items-center gap-1.5">
				<span class="muted">Its people move to</span>
				<select class="field !py-1" bind:value={item.to}>
					{#each rows as r (r.key)}<option value={r.key}>{r.name || 'New tier'}</option>{/each}
				</select>
			</label>
			<button type="button" class="ml-auto btn-quiet !min-h-7" onclick={() => keep(index)}>
				Keep it
			</button>
		</div>
	{/each}

	<button type="button" class="btn" onclick={add} disabled={rows.length >= 20}>+ Add tier</button>

	<SectionCard title="New contacts">
		<div class="flex flex-wrap gap-x-6 gap-y-2 text-xs">
			<label class="flex items-center gap-1.5">
				<span class="muted">Imported from Google</span>
				<select class="field !py-1" bind:value={imported}>
					{#each rows as r (r.key)}<option value={r.key}>{r.name || 'New tier'}</option>{/each}
				</select>
			</label>
			<label class="flex items-center gap-1.5">
				<span class="muted">Added by you</span>
				<select class="field !py-1" bind:value={added}>
					{#each rows as r (r.key)}<option value={r.key}>{r.name || 'New tier'}</option>{/each}
				</select>
			</label>
		</div>
	</SectionCard>

	<form method="POST" action="?/saveTiers" use:enhance={submit} class="flex gap-2">
		<input type="hidden" name="payload" value={payload} />
		<button class="btn-primary" disabled={working}>{working ? 'Saving…' : 'Save tiers'}</button>
		<button type="button" class="btn-quiet" onclick={() => start(settings)}>
			Discard changes
		</button>
	</form>
</div>

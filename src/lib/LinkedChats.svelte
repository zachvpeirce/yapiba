<!-- The senders in messages that belong to this contact, and the way to say one does not. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import type { Linked } from '#lib/inbox.ts';
	import { askLink, askLinked, askUnlink, fresh } from '#lib/messages.svelte.ts';
	import { offerUndo } from '#lib/undo.svelte.ts';

	let { personId }: { personId: string } = $props();

	let linked = $state.raw<Linked[]>([]);
	let failed = $state(false);

	async function load(id: string) {
		try {
			linked = (await askLinked(id)).linked;
		} catch {
			failed = true;
		}
	}

	$effect(() => {
		void fresh.tick;
		const id = personId;
		untrack(() => load(id));
	});

	async function change(ask: () => Promise<{ done: boolean }>, id: string) {
		try {
			failed = !(await ask()).done;
			await invalidateAll();
			await load(id);
		} catch {
			failed = true;
		}
	}

	function remove(item: Linked) {
		const id = personId;
		change(() => askUnlink(item.identityId, id), id);
		offerUndo(`${item.channel} chat unlinked`, () => {
			change(() => askLink(item.identityId, id, true), id);
		});
	}
</script>

{#if linked.length}
	<h3 class="mt-3 text-xs font-semibold">Linked in messages</h3>
	<ul class="divide-y divide-slate-200 dark:divide-slate-800">
		{#each linked as item (item.identityId)}
			<li class="flex items-center gap-3 py-2">
				<span class="min-w-0 flex-1 text-xs">
					<span class="flex items-center gap-1.5 font-semibold">
						<ChannelIcon channel={item.channel} />
						<span class="truncate">{item.name}</span>
					</span>
					<span class="block break-all muted">
						{item.handle ?? `No username on ${item.channel}`}
					</span>
				</span>
				<button class="btn-quiet min-h-7 pointer-coarse:min-h-10" onclick={() => remove(item)}>
					Unlink
				</button>
			</li>
		{/each}
	</ul>
{/if}
{#if failed}
	<p class="mt-1 flex items-center gap-2 text-xs text-rose-600 dark:text-rose-400" role="status">
		<span>Could not update linked chats. Check your connection.</span>
		<button type="button" class="btn-quiet min-h-7 px-2" onclick={() => load(personId)}>
			Try again
		</button>
	</p>
{/if}

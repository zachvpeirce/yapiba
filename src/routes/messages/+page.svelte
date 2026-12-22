<!-- Only seen on wide screens: the list is already beside this. -->
<script lang="ts">
	import { resolve } from '$app/paths';
	import Avatar from '#lib/Avatar.svelte';
	import ChannelIcon from '#lib/ChannelIcon.svelte';
	import StatusMark from '#lib/StatusMark.svelte';
	import { displayName } from '#lib/contact.ts';
	import { data, isUnanswered, isUnread, person } from '#lib/store.svelte.ts';
	import type { Conversation } from '#lib/types.ts';

	function convHref(c: Conversation) {
		if (c.kind === 'group') return resolve('/group/[id]', { id: c.id });
		const who = person(c.participantIds[0]);
		if (!who) return resolve('/thread/[id]', { id: c.id });
		return `${resolve('/thread/[id]', { id: who.id })}?chat=${encodeURIComponent(c.id)}`;
	}

	function convTitle(c: Conversation) {
		if (c.kind === 'group') return c.title ?? 'Group';
		const who = person(c.participantIds[0]);
		return who ? displayName(who) : (c.title ?? 'Conversation');
	}

	/**
	 * Surface one calm starting point without ever showing an unsolicited inbox total:
	 * the most recent unread or unanswered conversation, if any.
	 */
	const nextWaiting = $derived.by(() => {
		const ordered = [...data.conversations].sort(
			(a, b) => (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0)
		);
		const unread = ordered.find(isUnread);
		if (unread) return { conversation: unread, reason: 'Unread' as const };
		const unanswered = ordered.find(isUnanswered);
		if (unanswered) return { conversation: unanswered, reason: 'Unanswered' as const };
		return undefined;
	});
</script>

<main class="flex h-full items-center justify-center p-8">
	<div class="w-full max-w-sm space-y-5 text-center">
		<div class="space-y-2.5">
			<div
				aria-hidden="true"
				class={[
					'mx-auto flex size-11 items-center justify-center rounded-2xl ring-1 ring-inset',
					nextWaiting
						? 'bg-blue-500/10 text-blue-600 ring-blue-500/20 dark:text-blue-400'
						: 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/20 dark:text-emerald-400'
				]}
			>
				{#if nextWaiting}
					<svg
						viewBox="0 0 24 24"
						class="size-5 fill-none stroke-current stroke-[1.8]"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 3.5V6z" />
						<path d="M8 9.5h8M8 13h5" />
					</svg>
				{:else}
					<svg
						viewBox="0 0 24 24"
						class="size-5 fill-none stroke-current stroke-[1.9]"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M20 7 9.5 17.5 4 12" />
					</svg>
				{/if}
			</div>

			<h2 class="text-sm font-extrabold tracking-tight">
				{nextWaiting ? 'Ready when you are' : 'Quiet inbox'}
			</h2>
			<p class="text-xs leading-relaxed muted">
				{#if nextWaiting}
					Pick a chat on the left, or jump straight into the next one waiting below.
				{:else}
					Nothing waiting on a reply right now. Choose anyone on the left to pick up a chat.
				{/if}
			</p>
		</div>

		{#if nextWaiting}
			{@const c = nextWaiting.conversation}
			{@const title = convTitle(c)}
			<a
				href={convHref(c)}
				class="group flex items-center gap-3 card p-3 text-left transition-[border-color,box-shadow] duration-150 hover:border-blue-500/70 hover:shadow-sm"
			>
				<Avatar name={title} />
				<div class="min-w-0 flex-1">
					<div class="flex items-center gap-1.5">
						<span class="truncate text-[13px] font-bold">{title}</span>
						<StatusMark status={nextWaiting.reason === 'Unread' ? 'unread' : 'unanswered'} />
					</div>
					<p class="mt-0.5 flex items-center gap-1.5 text-xs muted">
						<ChannelIcon channel={c.channel} text={c.channel} bare tinted />
						<span>· {nextWaiting.reason}</span>
					</p>
				</div>
				<span
					aria-hidden="true"
					class="text-slate-400 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-blue-600 dark:group-hover:text-blue-400"
				>
					<svg
						viewBox="0 0 16 16"
						class="size-4 fill-none stroke-current stroke-2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<path d="M6 3.5 10.5 8 6 12.5" />
					</svg>
				</span>
			</a>
		{/if}
	</div>
</main>

<!-- Something you sent or scheduled from here, until it is read back from Beeper. -->
<script lang="ts">
	import AttachmentView from '#lib/AttachmentView.svelte';
	import type { Outgoing } from '#lib/inbox.ts';
	import { isEmojiOnly } from '#lib/linkify.ts';
	import { outboxFileUrl } from '#lib/messages.svelte.ts';
	import QuoteBlock from '#lib/QuoteBlock.svelte';
	import RichText from '#lib/RichText.svelte';
	import { timeText, whenText } from '#lib/rules.ts';
	import ScheduleBox from '#lib/ScheduleBox.svelte';
	import type { Quote } from '#lib/types.ts';

	let {
		item,
		quote,
		canSend,
		source,
		local,
		onreuse,
		onclear,
		onsend,
		onmove,
		oncancel,
		onedit
	}: {
		item: Outgoing;
		quote?: Quote;
		canSend: boolean;
		/** Which source the chats come from, so the wording names it right. */
		source?: 'beeper' | 'matrix';
		/** Set while this is only on this screen, with no answer for it yet. */
		local?: {
			fileName?: string;
			scheduling: boolean;
			busy: boolean;
			onretry: () => void;
			ondismiss: () => void;
		};
		onreuse?: () => void;
		onclear?: () => void;
		onsend?: () => void;
		onmove?: (at: Date) => void;
		oncancel?: () => void;
		onedit?: () => void;
	} = $props();

	const going = $derived(local?.scheduling ? 'scheduling… · ' : 'sending… · ');

	const settled = $derived(item.state === 'failed' || item.state === 'unknown');
	const waiting = $derived(item.state === 'scheduled' || item.state === 'held');
	/** Its own sentence, so it starts with a capital. */
	const where = $derived(source === 'matrix' ? 'Check in the chat’s own app' : 'Check in Beeper');
	const darkBubble = $derived(!settled && !waiting);
	const jumbo = $derived(
		darkBubble && !item.file && !quote && !!item.text && isEmojiOnly(item.text)
	);
	let moving = $state(false);
</script>

<div class="anim-msg-in mt-1.5 flex w-full flex-col items-end">
	<div
		class={[
			'max-w-[88%] rounded-2xl lg:max-w-[72%]',
			jumbo ? 'px-1.5 py-0.5' : 'px-3 py-1.5',
			settled || item.state === 'held'
				? 'border border-amber-500/60 bg-amber-500/10 text-slate-900 dark:text-slate-100'
				: item.state === 'scheduled'
					? 'border border-dashed border-blue-500/70 bg-blue-500/6 text-slate-900 dark:text-slate-100'
					: jumbo
						? ''
						: 'bg-blue-600 text-white shadow-xs',
			item.state === 'sending' && 'opacity-70'
		]}
	>
		{#if quote}
			<QuoteBlock {quote} onbubble={darkBubble} />
		{/if}
		{#if item.file}
			<div class="my-0.5">
				<AttachmentView
					file={{
						type: item.file.voice ? 'audio' : 'unknown',
						name: item.file.name,
						mimeType: item.file.mimeType,
						bytes: item.file.bytes,
						seconds: item.file.voice?.seconds,
						voice: !!item.file.voice
					}}
					onBubble={darkBubble}
					src={outboxFileUrl(item.id)}
				/>
			</div>
		{/if}
		{#if local?.fileName}
			<p class="my-0.5 text-xs font-semibold break-all">{local.fileName}</p>
		{/if}
		{#if jumbo}
			<p class="text-right text-3xl leading-snug">{item.text.trim()}</p>
			<p class="text-right text-[10px] muted tabular-nums">
				{item.state === 'sending' ? going : ''}{timeText(item.at)}
			</p>
		{:else}
			<p class="text-[13.5px] leading-relaxed break-words">
				{#if item.text}
					<RichText text={item.text} onBubble={darkBubble} compactUrls />
				{/if}
				{#if !waiting}
					<span class="ml-2 text-[10px] whitespace-nowrap tabular-nums opacity-75">
						{item.state === 'sending' ? going : ''}{timeText(item.at)}
					</span>
				{/if}
			</p>
		{/if}
		{#if waiting}
			<p class="mt-1.5 text-xs font-semibold" role="status">
				{#if item.state === 'held'}
					Not sent, waiting for you. {item.problem}
				{:else}
					Sends {whenText(item.sendAt!, new Date())}
					<span class="font-normal muted">
						· picked {timeText(item.wantedAt!)}
						{item.problem ? ` · retrying: ${item.problem}` : ''}
					</span>
				{/if}
			</p>
			<div class="mt-2 flex flex-wrap justify-end gap-1.5">
				<button class="btn !min-h-7" disabled={!canSend} onclick={onsend}>Send now</button>
				<button
					class="btn !min-h-7"
					disabled={!canSend}
					aria-expanded={moving}
					onclick={() => (moving = !moving)}
				>
					{item.state === 'held' ? 'New time' : 'Reschedule'}
				</button>
				<button class="btn !min-h-7" onclick={onedit}>Edit</button>
				<button class="btn-quiet !min-h-7" onclick={oncancel}>Cancel</button>
			</div>
		{:else if settled && local}
			<p class="mt-1.5 text-xs font-semibold" role="status">{item.problem}</p>
			<div class="mt-2 flex flex-wrap justify-end gap-1.5">
				<button class="btn !min-h-7" disabled={!canSend || local.busy} onclick={local.onretry}>
					Try again
				</button>
				<button class="btn-quiet !min-h-7" onclick={local.ondismiss}>Dismiss</button>
			</div>
		{:else if settled}
			<p class="mt-1.5 text-xs font-semibold" role="status">
				{#if item.state === 'failed'}
					Not sent. {item.problem}
				{:else}
					This may or may not have gone. {item.problem} {where} before sending it again.
				{/if}
			</p>
			<div class="mt-2 flex flex-wrap justify-end gap-1.5">
				<button class="btn !min-h-7" onclick={onreuse}>Put back in box</button>
				<button class="btn-quiet !min-h-7" onclick={onclear}>Clear</button>
			</div>
		{/if}
	</div>

	<!-- Rendered full-width below the bubble so ScheduleBox never clips on narrow phones. -->
	{#if moving}
		<div class="w-full max-w-md">
			<ScheduleBox
				confirm="Confirm time"
				onclose={() => (moving = false)}
				onpick={(at) => {
					moving = false;
					onmove?.(at);
				}}
			/>
		</div>
	{/if}
</div>

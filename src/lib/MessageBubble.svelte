<!-- Message text is untrusted: it is only ever shown as text or safe http(s)/mailto links. -->
<script lang="ts">
	import AttachmentView from '#lib/AttachmentView.svelte';
	import CopyButton from '#lib/CopyButton.svelte';
	import EmojiPicker from '#lib/EmojiPicker.svelte';
	import { isEmojiOnly } from '#lib/linkify.ts';
	import QuoteBlock from '#lib/QuoteBlock.svelte';
	import RichText from '#lib/RichText.svelte';
	import { timeText } from '#lib/rules.ts';
	import type { Message } from '#lib/types.ts';

	/** The quick reactions; the full picker is one click away via +. */
	const QUICK = ['❤️', '👍', '😂', '😮', '😢', '🙏'];

	let {
		message,
		from,
		onMine,
		quoteName,
		groupedTop = false,
		groupedBottom = false,
		highlighted = false,
		fresh = false,
		source = 'beeper',
		onreply,
		onreact,
		onjump
	}: {
		message: Message;
		from?: string;
		onMine?: boolean;
		quoteName?: string;
		groupedTop?: boolean;
		groupedBottom?: boolean;
		highlighted?: boolean;
		fresh?: boolean;
		/** Which source the chats come from, so attachment wording names it right. */
		source?: 'beeper' | 'matrix';
		onreply?: () => void;
		onreact?: (key: string, on: boolean) => void;
		onjump?: (id: string) => void;
	} = $props();

	let revealed = $state(false);
	let picking = $state(false);
	let fullEmoji = $state(false);
	let tapped = $state(false);
	let copyActive = $state(false);
	let poppedReaction = $state<string | null>(null);
	let poppedTimer: ReturnType<typeof setTimeout> | undefined;
	let root = $state<HTMLElement>();

	const mineKeys = $derived(new Set(message.myReactions ?? []));
	const counts = $derived.by(() => {
		const found = new Map<string, number>();
		for (const key of message.reactions ?? []) found.set(key, (found.get(key) ?? 0) + 1);
		for (const key of mineKeys) if (!found.has(key)) found.set(key, 1);
		return [...found];
	});

	const mine = $derived(message.senderId === 'me');
	const hasText = $derived(!message.deleted && !!message.text.trim());
	const jumbo = $derived(
		hasText && !message.attachments?.length && !message.replyTo && isEmojiOnly(message.text)
	);
	const hasActions = $derived(!!onreply || !!onreact || hasText);
	const actionsOpen = $derived(tapped || picking || fullEmoji || copyActive);

	function closePickers() {
		picking = false;
		fullEmoji = false;
		tapped = false;
	}

	function onBubbleClick(event: MouseEvent) {
		if (!hasActions) return;
		if (typeof matchMedia === 'undefined' || !matchMedia('(hover: none)').matches) return;
		if ((event.target as HTMLElement).closest('a, button, audio, video')) return;
		if (window.getSelection()?.toString()) return;
		tapped = !tapped;
	}

	function toggle(key: string) {
		closePickers();
		const adding = !mineKeys.has(key);
		if (adding) {
			poppedReaction = key;
			clearTimeout(poppedTimer);
			poppedTimer = setTimeout(() => (poppedReaction = null), 300);
		}
		onreact?.(key, adding);
	}

	const radius = $derived.by(() => {
		if (mine) {
			if (groupedTop && groupedBottom) return 'rounded-2xl rounded-r-md';
			if (groupedTop) return 'rounded-2xl rounded-tr-md';
			if (groupedBottom) return 'rounded-2xl rounded-br-md';
			return 'rounded-2xl';
		}
		if (groupedTop && groupedBottom) return 'rounded-2xl rounded-l-md';
		if (groupedTop) return 'rounded-2xl rounded-tl-md';
		if (groupedBottom) return 'rounded-2xl rounded-bl-md';
		return 'rounded-2xl';
	});
	$effect(() => {
		if (!picking && !fullEmoji && !tapped) return;
		const onKeydown = (e: KeyboardEvent) => {
			if (e.key === 'Escape') closePickers();
		};
		const onPointerdown = (e: PointerEvent) => {
			if (!root?.contains(e.target as Node)) closePickers();
		};
		window.addEventListener('keydown', onKeydown);
		window.addEventListener('pointerdown', onPointerdown);
		return () => {
			window.removeEventListener('keydown', onKeydown);
			window.removeEventListener('pointerdown', onPointerdown);
		};
	});
</script>

{#if message.reaction && !message.deleted}
	<p
		class="-mt-0.5 max-w-[85%] shrink-0 truncate px-3 text-xs muted lg:max-w-[70%] {(onMine ??
		(!mine && !from))
			? 'self-end'
			: 'self-start'}"
		title={message.text}
	>
		{from ? `${from}: ` : ''}{message.text}
	</p>
{:else}
	<div
		bind:this={root}
		data-message={message.id}
		class={[
			'group relative flex max-w-[88%] items-center gap-1.5 lg:max-w-[72%]',
			mine ? 'flex-row-reverse self-end' : 'self-start',
			!groupedTop && 'mt-1.5',
			fresh && 'anim-msg-in'
		]}
	>
		<div
			role="presentation"
			onclick={onBubbleClick}
			class={[
				'flex min-w-0 flex-col items-start transition-shadow',
				jumbo
					? 'px-1.5 py-0.5'
					: [
							radius,
							'px-3 py-1.5',
							mine ? 'bg-blue-600 text-white shadow-xs' : 'border border-hairline surface-panel'
						],
				highlighted &&
					'anim-jump-pulse ring-2 ring-blue-500 ring-offset-2 ring-offset-slate-100 dark:ring-offset-slate-950'
			]}
		>
			{#if from && !groupedTop}
				<p class="mb-0.5 text-[11px] font-bold text-blue-600 dark:text-blue-400">{from}</p>
			{/if}
			{#if message.replyTo}
				<QuoteBlock
					quote={message.replyTo}
					name={quoteName}
					onbubble={mine}
					onjump={() => onjump?.(message.replyTo!.id)}
				/>
			{/if}
			{#if !message.deleted && message.attachments?.length}
				<div class="my-0.5 flex max-w-full flex-col items-start gap-1">
					{#each message.attachments as file, index (index)}
						<AttachmentView
							{file}
							onBubble={mine}
							{source}
							src="/api/messages/file?chat={encodeURIComponent(
								message.conversationId
							)}&message={encodeURIComponent(message.id)}&n={index}"
						/>
					{/each}
				</div>
			{/if}

			{#if jumbo}
				<div class="flex flex-col {mine ? 'items-end' : 'items-start'}">
					<p class="text-3xl leading-snug tracking-wide">{message.text.trim()}</p>
					<span class="text-[10px] muted tabular-nums">
						{timeText(message.at)}
						{#if mine && message.receipt}
							· {message.receipt}
						{/if}
					</span>
				</div>
			{:else}
				<p class="max-w-full text-[13.5px] leading-relaxed break-words">
					{#if message.deleted}
						<span class="italic opacity-75">Message deleted</span>
						{#if message.text}
							<button
								class="ml-1.5 cursor-pointer text-xs font-semibold underline underline-offset-2"
								aria-expanded={revealed}
								onclick={() => (revealed = !revealed)}
							>
								{revealed ? 'Hide' : 'Show'}
							</button>
						{/if}
						{#if revealed}
							<span class="mt-1 block">
								<RichText text={message.text} onBubble={mine} compactUrls />
							</span>
						{/if}
					{:else if message.text}
						<RichText text={message.text} onBubble={mine} compactUrls />
					{/if}
					<span
						class={[
							'inline-flex items-center gap-0.5 text-[10px] whitespace-nowrap tabular-nums opacity-70',
							message.text || message.deleted ? 'ml-2' : 'mt-0.5'
						]}
					>
						{message.edited && !message.deleted ? 'edited · ' : ''}{timeText(message.at)}
						{#if mine && message.receipt}
							{@const label = { sent: 'Sent', delivered: 'Delivered', read: 'Read' }[
								message.receipt
							]}
							<svg
								viewBox="0 0 18 12"
								role="img"
								aria-label={label}
								class="ml-0.5 inline-block h-3 w-4 fill-none stroke-current stroke-[1.6] align-[-1px] {message.receipt ===
								'read'
									? 'text-sky-300 opacity-100'
									: 'opacity-80'}"
								stroke-linecap="round"
								stroke-linejoin="round"
							>
								<title>{label}</title>
								{#if message.receipt === 'sent'}
									<path d="M4 6.5l3 3L14 2" />
								{:else}
									<path d="M1 6.5l3 3L11 2M7.5 9l1 .8L15.5 2" />
								{/if}
							</svg>
						{/if}
					</span>
				</p>
			{/if}
		</div>

		{#if hasActions}
			<!-- Hidden until hover (or keyboard focus / touch tap / active picker) to keep the thread uncluttered. -->
			<div
				class={[
					'flex shrink-0 items-center gap-0.5 transition-opacity duration-150 ease-out group-hover:pointer-events-auto group-hover:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 motion-reduce:transition-none',
					actionsOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'
				]}
			>
				{#if onreply}
					<button
						type="button"
						class="relative inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition-[background-color,color,transform] duration-150 ease-out before:absolute before:-inset-x-px before:-inset-y-1.5 before:content-[''] hover:bg-slate-200/70 hover:text-slate-900 active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
						aria-label="Reply to this message"
						title="Reply"
						onclick={() => {
							tapped = false;
							onreply();
						}}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							class="mx-auto size-3.5 fill-none stroke-current stroke-2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 6 6v3" />
						</svg>
					</button>
				{/if}
				{#if onreact}
					<button
						type="button"
						class="relative inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-slate-500 transition-[background-color,color,transform] duration-150 ease-out before:absolute before:-inset-x-px before:-inset-y-1.5 before:content-[''] hover:bg-slate-200/70 hover:text-slate-900 active:scale-[0.96] motion-reduce:transition-none motion-reduce:active:scale-100 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
						aria-label="React to this message"
						aria-expanded={picking}
						title="React"
						onclick={() => {
							picking = !picking;
							fullEmoji = false;
						}}
					>
						<svg
							aria-hidden="true"
							viewBox="0 0 24 24"
							class="mx-auto size-3.5 fill-none stroke-current stroke-2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<circle cx="12" cy="12" r="9" />
							<path d="M8 14.5a5 5 0 0 0 8 0M9 9.5h.01M15 9.5h.01" />
						</svg>
					</button>
				{/if}
				{#if hasText}
					<CopyButton
						value={message.text}
						label="Copy message"
						compact
						class="size-7 rounded-lg before:!-inset-x-px before:!-inset-y-1.5"
						onactive={(active) => {
							copyActive = active;
							if (!active) tapped = false;
						}}
					/>
				{/if}
			</div>
		{/if}

		{#if picking && onreact}
			<div
				role="group"
				aria-label="Choose a reaction"
				class="anim-popover absolute bottom-full z-20 mb-1 flex items-center gap-0.5 card rounded-full px-1.5 py-1 shadow-xl {mine
					? 'right-0'
					: 'left-0'}"
			>
				{#each QUICK as key (key)}
					<button
						type="button"
						aria-pressed={mineKeys.has(key)}
						aria-label="{mineKeys.has(key) ? 'Remove' : 'React with'} {key}"
						class={[
							'size-7 cursor-pointer rounded-full text-base transition-transform hover:scale-110 hover:bg-slate-500/15',
							mineKeys.has(key) && 'bg-blue-500/25'
						]}
						onclick={() => toggle(key)}
					>
						{key}
					</button>
				{/each}
				<button
					type="button"
					class="flex size-7 cursor-pointer items-center justify-center rounded-full text-xs font-bold muted hover:bg-slate-500/15 hover:text-slate-900 dark:hover:text-white"
					aria-label="More emoji"
					title="More emoji"
					onclick={() => {
						picking = false;
						fullEmoji = true;
					}}
				>
					+
				</button>
			</div>
		{/if}

		{#if fullEmoji && onreact}
			<EmojiPicker
				align={mine ? 'right' : 'left'}
				onpick={(char) => toggle(char)}
				onclose={closePickers}
			/>
		{/if}
	</div>

	{#if counts.length}
		<p class="-mt-0.5 flex flex-wrap gap-1 px-2 text-xs {mine ? 'self-end' : 'self-start'}">
			{#each counts as [key, n] (key)}
				<button
					type="button"
					disabled={!onreact}
					aria-pressed={mineKeys.has(key)}
					aria-label="{key}{n > 1 ? ` ${n}` : ''}{mineKeys.has(key) ? ', yours' : ''}"
					class={[
						'inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-xs transition-colors',
						mineKeys.has(key)
							? 'bg-blue-500/20 text-blue-900 ring-1 ring-blue-500/50 dark:text-blue-200'
							: 'bg-slate-500/10 hover:bg-slate-500/20',
						onreact && 'cursor-pointer',
						poppedReaction === key && 'anim-reaction-pop'
					]}
					onclick={() => toggle(key)}
				>
					<span>{key}</span>
					{#if n > 1}<span class="font-semibold tabular-nums">{n}</span>{/if}
				</button>
			{/each}
		</p>
	{/if}
{/if}

<!--
	One file in a message. It is fetched from this app's server only when shown (pictures) or
	played. Someone else made it, so it is only ever a picture, a player or a download.
-->
<script lang="ts">
	import {
		audioPlayer,
		formatAudioTime,
		seekAudio,
		stopAudio,
		toggleAudio
	} from '#lib/audioPlayer.svelte.ts';
	import { kindOf, sizeText } from '#lib/files.ts';
	import type { Attachment } from '#lib/types.ts';

	let {
		file,
		src,
		onBubble = false,
		source = 'beeper'
	}: {
		file: Attachment;
		src: string;
		onBubble?: boolean;
		/** Which source the chats come from, so the wording names it right. */
		source?: 'beeper' | 'matrix';
	} = $props();

	let failed = $state(false);
	let lightboxOpen = $state(false);
	let large = $state<HTMLDialogElement>();

	$effect(() => {
		if (lightboxOpen && large && !large.open) large.showModal();
	});

	const kind = $derived(failed ? 'file' : kindOf(file));
	const label = $derived(file.name ?? (file.voice ? 'Voice message' : 'Attachment'));
	const box = $derived.by(() => {
		const { width = 240, height = 180 } = file;
		const most = file.sticker ? 128 : 256;
		const scale = Math.min(most / width, 288 / height, 1);
		const wide = Math.max(Math.round(width * scale), 64);
		const high = Math.max(Math.round(height * scale), 48);
		return `width: ${wide}px; aspect-ratio: ${wide} / ${high}`;
	});

	const isAudioActive = $derived(kind === 'audio' && audioPlayer.src === src);
	const isAudioLoading = $derived(isAudioActive && audioPlayer.status === 'loading');
	const isAudioPlaying = $derived(isAudioActive && audioPlayer.status === 'playing');
	const audioDuration = $derived(
		isAudioActive && audioPlayer.duration > 0 ? audioPlayer.duration : (file.seconds ?? 0)
	);
	const audioCurrent = $derived(isAudioActive ? audioPlayer.currentTime : 0);

	$effect(() => {
		if (isAudioActive && audioPlayer.error) failed = true;
	});

	$effect(() => {
		const currentSrc = src;
		return () => stopAudio(currentSrc);
	});
</script>

{#if kind === 'image'}
	<button
		type="button"
		class="block max-w-full cursor-zoom-in overflow-hidden rounded-xl bg-black/10"
		style={box}
		aria-label="Open {label} larger"
		onclick={() => (lightboxOpen = true)}
	>
		<img
			{src}
			alt={label}
			loading="lazy"
			decoding="async"
			class="size-full rounded-xl object-contain outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
			onerror={() => (failed = true)}
		/>
	</button>
	{#if lightboxOpen}
		<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
		<dialog
			bind:this={large}
			class="m-auto max-h-dvh max-w-full bg-transparent p-3 backdrop:bg-black/80 backdrop:backdrop-blur-xs"
			aria-label={label}
			onclose={() => (lightboxOpen = false)}
			onclick={(e) => e.target === large && large?.close()}
		>
			<img
				{src}
				alt={label}
				decoding="async"
				class="max-h-[85dvh] max-w-full rounded-xl shadow-2xl outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
			/>
			<div class="mt-3 flex justify-center gap-2">
				<a class="btn" href={src} download={file.name ?? ''}>Save</a>
				<button type="button" class="btn" onclick={() => large?.close()}>Close</button>
			</div>
		</dialog>
	{/if}
{:else if kind === 'video'}
	<!-- svelte-ignore a11y_media_has_caption -->
	<video
		{src}
		controls
		playsinline
		preload="none"
		loop={file.gif}
		poster={file.poster ? `${src}&poster=1` : undefined}
		class="max-w-full rounded-xl bg-black"
		style={box}
		onerror={() => (failed = true)}
	></video>
{:else if kind === 'audio'}
	<div
		class={[
			'flex max-w-full min-w-52 items-center gap-2.5 rounded-xl px-2.5 py-2 [contain:layout_style]',
			onBubble
				? 'bg-white/12 text-white'
				: 'border border-hairline bg-slate-100/80 text-slate-900 dark:bg-slate-800/70 dark:text-slate-100'
		]}
	>
		<button
			type="button"
			class={[
				'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-transform active:scale-95 pointer-coarse:size-10',
				onBubble
					? 'bg-white text-blue-600 hover:bg-white/90'
					: 'bg-blue-600 text-white hover:bg-blue-500'
			]}
			aria-label="{isAudioPlaying ? 'Pause' : 'Play'} {file.voice ? 'voice message' : label}"
			aria-pressed={isAudioPlaying}
			onclick={() => toggleAudio(src, { bytes: file.bytes, duration: file.seconds })}
		>
			{#if isAudioLoading}
				<svg
					aria-hidden="true"
					viewBox="0 0 24 24"
					class="size-4 animate-spin fill-none stroke-current stroke-2"
				>
					<circle cx="12" cy="12" r="9" class="opacity-25" />
					<path d="M21 12a9 9 0 0 0-9-9" stroke-linecap="round" />
				</svg>
			{:else if isAudioPlaying}
				<svg aria-hidden="true" viewBox="0 0 24 24" class="size-3.5 fill-current">
					<rect x="6" y="5" width="4" height="14" rx="1" />
					<rect x="14" y="5" width="4" height="14" rx="1" />
				</svg>
			{:else}
				<svg aria-hidden="true" viewBox="0 0 24 24" class="size-3.5 translate-x-[1px] fill-current">
					<path d="M7 5.5v13l11-6.5z" />
				</svg>
			{/if}
		</button>
		<div class="min-w-0 flex-1">
			<div class="flex items-center justify-between gap-2 text-[11px]">
				<span class="truncate font-semibold">{file.voice ? 'Voice message' : label}</span>
				<span class="shrink-0 tabular-nums opacity-80">
					{#if isAudioActive && audioDuration > 0}
						{formatAudioTime(audioCurrent)} / {formatAudioTime(audioDuration)}
					{:else if isAudioActive && audioCurrent > 0}
						{formatAudioTime(audioCurrent)}
					{:else if audioDuration > 0}
						{formatAudioTime(audioDuration)}
					{:else if file.bytes}
						{sizeText(file.bytes)}
					{/if}
				</span>
			</div>
			<input
				type="range"
				min="0"
				max={audioDuration > 0 ? audioDuration : 100}
				step="0.1"
				value={audioDuration > 0 ? Math.min(audioCurrent, audioDuration) : 0}
				disabled={!isAudioActive || audioDuration <= 0}
				aria-label="Seek {file.voice ? 'voice message' : label}"
				class={[
					'mt-1 h-1.5 w-full cursor-pointer rounded-full disabled:cursor-default disabled:opacity-50',
					onBubble ? 'accent-white' : 'accent-blue-600'
				]}
				oninput={(e) => seekAudio(src, Number(e.currentTarget.value))}
			/>
		</div>
	</div>
{:else}
	<a
		class="flex max-w-full items-center gap-2 rounded-lg border border-current/25 px-2.5 py-1.5 text-xs font-semibold underline-offset-2 hover:underline"
		href={src}
		download={file.name ?? ''}
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			class="size-4 shrink-0 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
			<path d="M14 2v6h6" />
		</svg>
		<span class="min-w-0 truncate">{label}</span>
		<span class="shrink-0 font-normal opacity-75">
			{file.bytes ? sizeText(file.bytes) : 'Download'}
		</span>
	</a>
{/if}
{#if failed}
	<span class="block text-[11px] opacity-75">
		Cannot show it here. Try the download, or open
		{source === 'matrix' ? 'the chat’s own app' : 'Beeper'}.
	</span>
{/if}

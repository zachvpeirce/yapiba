<!-- The file waiting in the message box, with a way to take it back out. -->
<script lang="ts">
	import { kindOf, sizeText } from '#lib/files.ts';
	import type { VoiceFile } from '#lib/voice.ts';

	let { file, onremove }: { file: VoiceFile; onremove: () => void } = $props();

	// Shown from this device: nothing has been sent anywhere yet.
	let preview = $state('');
	$effect(() => {
		if (!file.voice && kindOf({ type: 'unknown', mimeType: file.type }) !== 'image') return;
		const url = URL.createObjectURL(file);
		preview = url;
		return () => {
			preview = '';
			URL.revokeObjectURL(url);
		};
	});
</script>

<div
	class="mb-2 flex items-center gap-2 rounded-[10px] bg-slate-100 p-1.5 text-xs dark:bg-slate-800"
>
	{#if file.voice}
		<audio src={preview} controls class="h-10 min-w-0 flex-1" aria-label="Your recording"></audio>
	{:else if preview}
		<img
			src={preview}
			alt=""
			class="size-12 shrink-0 rounded object-cover outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
		/>
	{:else}
		<span
			aria-hidden="true"
			class="flex size-8 shrink-0 items-center justify-center rounded bg-slate-200/70 text-slate-600 dark:bg-slate-700/70 dark:text-slate-300"
		>
			<svg
				viewBox="0 0 24 24"
				class="size-4 fill-none stroke-current stroke-2"
				stroke-linecap="round"
				stroke-linejoin="round"
			>
				<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
				<path d="M14 2v6h6" />
			</svg>
		</span>
	{/if}
	{#if !file.voice}
		<span class="min-w-0 flex-1 truncate font-semibold">{file.name}</span>
		<span class="shrink-0 muted">{sizeText(file.size)}</span>
	{/if}
	<button type="button" class="btn-quiet shrink-0" onclick={onremove}>Remove</button>
</div>

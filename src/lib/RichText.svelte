<!--
	Safe rich text renderer: turns validated http(s) URLs and email addresses into links
	without ever using {@html}. Preserves spaces and line breaks cleanly.
-->
<script lang="ts">
	import { parseRichText } from '#lib/linkify.ts';

	let {
		text,
		onBubble = false,
		emails = true,
		compactUrls = false
	}: {
		text: string;
		/** True when rendered on a dark outgoing bubble. */
		onBubble?: boolean;
		emails?: boolean;
		compactUrls?: boolean;
	} = $props();

	const pieces = $derived(parseRichText(text, { emails, compactUrls }));
</script>

<!-- Spaces and line breaks in the text are shown as written, so no markup whitespace here. -->
<!-- prettier-ignore -->
<span class="whitespace-pre-wrap break-words">{#each pieces as piece, at (at)}{#if piece.href}<a
			href={piece.href}
			target={piece.kind === 'url' ? '_blank' : undefined}
			rel={piece.kind === 'url' ? 'noopener noreferrer nofollow' : undefined}
			title={piece.label ? piece.text : undefined}
			class={[
				'[overflow-wrap:anywhere] underline underline-offset-2',
				onBubble
					? 'decoration-white/70 hover:decoration-white'
					: 'text-blue-600 decoration-blue-500/40 hover:text-blue-500 hover:decoration-blue-500 dark:text-blue-400 dark:decoration-blue-400/40 dark:hover:text-blue-300'
			]}
			onclick={(e) => e.stopPropagation()}
		>{piece.label ?? piece.text}</a>{:else}{piece.text}{/if}{/each}</span>

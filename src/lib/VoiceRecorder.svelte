<!--
	Records a voice message. It only ever puts the recording in the reply box, where you play it
	back and press Send: nothing leaves this device from here. The button's parent is covered
	while recording, so it must be positioned.
-->
<script lang="ts">
	import { formatAudioTime } from '#lib/audioPlayer.ts';
	import {
		MAX_VOICE_SECONDS,
		oggOpusSeconds,
		RECORDING_TYPES,
		VOICE_NAME,
		VOICE_TYPE,
		WAVE_POINTS,
		waveform,
		webmToOgg,
		type VoiceFile
	} from '#lib/voice.ts';

	let {
		offered,
		longest = MAX_VOICE_SECONDS,
		onrecorded,
		onproblem
	}: {
		/** Whether to show the button. A recording already going carries on without it. */
		offered: boolean;
		/** The most seconds the chat takes. */
		longest?: number;
		onrecorded: (file: VoiceFile) => void;
		onproblem: (problem: string) => void;
	} = $props();

	// No microphone on a plain http address, and some browsers cannot record Opus.
	const type =
		typeof MediaRecorder === 'undefined' || !navigator.mediaDevices
			? undefined
			: RECORDING_TYPES.find((t) => MediaRecorder.isTypeSupported(t));

	let phase = $state<'idle' | 'starting' | 'recording'>('idle');
	let seconds = $state(0);
	let recorder: MediaRecorder | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	let keep = false;
	let gone = false;

	const release = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

	async function start() {
		if (!type || phase !== 'idle') return;
		phase = 'starting';
		onproblem('');
		let stream: MediaStream;
		try {
			stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
		} catch {
			phase = 'idle';
			onproblem('The microphone could not be used. Check that this site is allowed to.');
			return;
		}
		// The screen may have been left while the browser was asking.
		if (gone) return release(stream);
		try {
			const chunks: Blob[] = [];
			recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 32_000 });
			recorder.ondataavailable = (event) => chunks.push(event.data);
			recorder.onstop = () => {
				release(stream);
				clearInterval(timer);
				phase = 'idle';
				if (keep && !gone) finish(new Blob(chunks, { type }));
			};
			keep = false;
			recorder.start();
		} catch {
			release(stream);
			phase = 'idle';
			onproblem('This browser could not start recording.');
			return;
		}
		const began = Date.now();
		seconds = 0;
		timer = setInterval(() => {
			seconds = (Date.now() - began) / 1000;
			if (seconds >= longest) stop(true);
		}, 200);
		phase = 'recording';
	}

	function stop(wanted: boolean) {
		keep = wanted;
		if (recorder?.state === 'recording') recorder.stop();
	}

	/** Loudness for drawing. A flat line where the browser cannot decode its own recording. */
	async function shapeOf(blob: Blob) {
		const context = new AudioContext();
		try {
			const audio = await context.decodeAudioData(await blob.arrayBuffer());
			return waveform(audio.getChannelData(0));
		} catch {
			return Array<number>(WAVE_POINTS).fill(0);
		} finally {
			await context.close();
		}
	}

	async function finish(blob: Blob) {
		try {
			const raw = new Uint8Array(await blob.arrayBuffer());
			const ogg = blob.type.startsWith(VOICE_TYPE) ? raw : webmToOgg(raw);
			const length = oggOpusSeconds(ogg);
			if (!length || length < 0.5) return onproblem('That was too short to send.');
			const file: VoiceFile = new File([ogg], VOICE_NAME, { type: VOICE_TYPE });
			file.voice = { seconds: length, waveform: await shapeOf(blob) };
			if (!gone) onrecorded(file);
		} catch {
			onproblem('That recording could not be read. Try again.');
		}
	}

	$effect(() => () => {
		gone = true;
		stop(false);
	});
</script>

{#if type && offered && phase !== 'recording'}
	<button
		type="button"
		class="btn min-h-10 min-w-10 shrink-0 !px-0"
		aria-label="Record a voice message"
		title="Record a voice message"
		disabled={phase === 'starting'}
		onclick={start}
	>
		<svg
			aria-hidden="true"
			viewBox="0 0 24 24"
			class="size-4 fill-none stroke-current stroke-2"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<rect x="9" y="3" width="6" height="11" rx="3" />
			<path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
		</svg>
	</button>
{/if}
{#if phase === 'recording'}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="absolute -inset-0.5 z-10 flex items-center gap-2 surface-panel px-0.5"
		onkeydown={(event) => {
			if (event.key === 'Escape') stop(false);
		}}
	>
		<span aria-hidden="true" class="size-2.5 shrink-0 animate-pulse rounded-full bg-rose-600"
		></span>
		<span class="text-sm font-semibold" role="status">Recording</span>
		<span class="mr-auto text-sm muted tabular-nums">
			{formatAudioTime(seconds)} / {formatAudioTime(longest)}
		</span>
		<button type="button" class="btn-quiet min-h-10" onclick={() => stop(false)}>Cancel</button>
		<!-- Focused, so the keyboard is not left in the covered box. -->
		<button
			type="button"
			class="btn-primary min-h-10"
			{@attach (button: HTMLButtonElement) => button.focus()}
			onclick={() => stop(true)}
		>
			Done
		</button>
	</div>
{/if}

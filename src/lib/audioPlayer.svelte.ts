/** Reactive app-wide voice/audio player backed by a single HTMLAudioElement. */
import {
	createAudioController,
	formatAudioTime,
	type AudioSnapshot,
	type PlayOptions
} from './audioPlayer.ts';

export { formatAudioTime };

export const audioPlayer = $state<AudioSnapshot>({
	src: null,
	status: 'idle',
	currentTime: 0,
	duration: 0,
	error: false
});

let controller: ReturnType<typeof createAudioController> | undefined;
let pagehideBound = false;

function getController() {
	if (!controller) {
		controller = createAudioController({
			createAudio: () => new Audio(),
			fetchImpl: (input, init) => fetch(input, init),
			createObjectURL: (blob) => URL.createObjectURL(blob),
			revokeObjectURL: (url) => URL.revokeObjectURL(url),
			onUpdate: (next) => {
				audioPlayer.src = next.src;
				audioPlayer.status = next.status;
				audioPlayer.currentTime = next.currentTime;
				audioPlayer.duration = next.duration;
				audioPlayer.error = next.error;
			}
		});
	}
	if (!pagehideBound && typeof window !== 'undefined') {
		pagehideBound = true;
		window.addEventListener('pagehide', () => controller?.stop());
	}
	return controller;
}

export const toggleAudio = (src: string, options?: PlayOptions) =>
	getController().toggle(src, options);

export const seekAudio = (src: string, seconds: number) => getController().seek(src, seconds);

export const stopAudio = (onlySrc?: string) => controller?.stop(onlySrc);

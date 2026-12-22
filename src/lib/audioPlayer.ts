/**
 * Shared single-player audio controller for voice messages and audio attachments.
 * Keeping at most one active media pipeline app-wide avoids stacking Chrome WebMediaPlayer
 * instances, decoders, and prefetch buffers across long-lived message threads.
 */
export type AudioStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type AudioSnapshot = {
	src: string | null;
	status: AudioStatus;
	currentTime: number;
	duration: number;
	error: boolean;
};

/** Small voice notes are fetched once into a short-lived Blob URL for instant seeking. */
export const MAX_BLOB_AUDIO_BYTES = 5 * 1024 * 1024;

export function formatAudioTime(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
	const total = Math.floor(seconds);
	const hrs = Math.floor(total / 3600);
	const mins = Math.floor((total % 3600) / 60);
	const secs = total % 60;
	const pad = (n: number) => String(n).padStart(2, '0');
	return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export type AudioElementLike = {
	src: string;
	currentTime: number;
	duration: number;
	preload: string;
	play(): Promise<void> | void;
	pause(): void;
	load(): void;
	removeAttribute(name: string): void;
	addEventListener(type: string, listener: () => void): void;
	removeEventListener(type: string, listener: () => void): void;
};

export type AudioControllerDeps = {
	createAudio: () => AudioElementLike;
	fetchImpl: typeof fetch;
	createObjectURL: (blob: Blob) => string;
	revokeObjectURL: (url: string) => void;
	onUpdate: (snapshot: AudioSnapshot) => void;
};

export type PlayOptions = {
	bytes?: number;
	duration?: number;
};

export function createAudioController(deps: AudioControllerDeps) {
	let audio: AudioElementLike | undefined;
	let objectUrl: string | undefined;
	let aborter: AbortController | undefined;
	let playSeq = 0;

	let state: AudioSnapshot = {
		src: null,
		status: 'idle',
		currentTime: 0,
		duration: 0,
		error: false
	};

	function emit(patch: Partial<AudioSnapshot>) {
		state = { ...state, ...patch };
		deps.onUpdate(state);
	}

	function releaseMedia() {
		if (aborter) {
			aborter.abort();
			aborter = undefined;
		}
		if (audio) {
			audio.pause();
			audio.removeAttribute('src');
			audio.load();
		}
		if (objectUrl) {
			deps.revokeObjectURL(objectUrl);
			objectUrl = undefined;
		}
	}

	const onLoadedMetadata = () => {
		if (!state.src || !audio) return;
		if (Number.isFinite(audio.duration) && audio.duration > 0) {
			emit({ duration: audio.duration });
		}
	};

	const onTimeUpdate = () => {
		if (!state.src || !audio) return;
		const nextTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
		const nextDuration =
			Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration;
		if (Math.abs(nextTime - state.currentTime) >= 0.1 || nextDuration !== state.duration) {
			emit({ currentTime: nextTime, duration: nextDuration });
		}
	};

	const onPlay = () => {
		if (!state.src) return;
		emit({ status: 'playing', error: false });
	};

	const onPause = () => {
		if (!state.src || state.status === 'idle' || state.status === 'error') return;
		emit({ status: 'paused' });
	};

	const onEnded = () => {
		if (!state.src) return;
		// Release the decoder and Blob URL as soon as a voice note finishes.
		stop();
	};

	const onError = () => {
		if (!state.src) return;
		const failedSrc = state.src;
		releaseMedia();
		emit({ src: failedSrc, status: 'error', currentTime: 0, error: true });
	};

	function ensureAudio(): AudioElementLike {
		if (!audio) {
			audio = deps.createAudio();
			audio.preload = 'none';
			audio.addEventListener('loadedmetadata', onLoadedMetadata);
			audio.addEventListener('timeupdate', onTimeUpdate);
			audio.addEventListener('play', onPlay);
			audio.addEventListener('pause', onPause);
			audio.addEventListener('ended', onEnded);
			audio.addEventListener('error', onError);
		}
		return audio;
	}

	function stop(onlySrc?: string) {
		if (onlySrc && state.src !== onlySrc) return;
		playSeq++;
		releaseMedia();
		if (
			state.src !== null ||
			state.status !== 'idle' ||
			state.currentTime !== 0 ||
			state.duration !== 0 ||
			state.error
		) {
			emit({ src: null, status: 'idle', currentTime: 0, duration: 0, error: false });
		}
	}

	async function startPlayback(src: string, options: PlayOptions = {}) {
		stop();
		const seq = ++playSeq;
		const initialDuration =
			options.duration && Number.isFinite(options.duration) && options.duration > 0
				? options.duration
				: 0;
		emit({ src, status: 'loading', currentTime: 0, duration: initialDuration, error: false });

		const el = ensureAudio();
		const useBlob = !options.bytes || options.bytes <= MAX_BLOB_AUDIO_BYTES;

		try {
			if (useBlob) {
				const controller = new AbortController();
				aborter = controller;
				const response = await deps.fetchImpl(src, {
					signal: controller.signal,
					credentials: 'same-origin'
				});
				if (seq !== playSeq) return;
				if (!response.ok) throw new Error(String(response.status));
				const blob = await response.blob();
				if (seq !== playSeq) return;
				aborter = undefined;
				objectUrl = deps.createObjectURL(blob);
				el.src = objectUrl;
			} else {
				el.src = src;
			}
			await el.play();
			if (seq !== playSeq) return;
			emit({ status: 'playing', error: false });
		} catch (caught) {
			if (seq !== playSeq) return;
			if (caught instanceof Error && caught.name === 'AbortError') return;
			releaseMedia();
			emit({ src, status: 'error', currentTime: 0, error: true });
		}
	}

	async function toggle(src: string, options?: PlayOptions) {
		if (state.src === src) {
			if (state.status === 'playing') {
				audio?.pause();
				emit({ status: 'paused' });
				return;
			}
			if (state.status === 'paused' && audio) {
				try {
					await audio.play();
					emit({ status: 'playing', error: false });
				} catch {
					releaseMedia();
					emit({ src, status: 'error', currentTime: 0, error: true });
				}
				return;
			}
			if (state.status === 'loading') {
				stop(src);
				return;
			}
		}
		await startPlayback(src, options);
	}

	function seek(src: string, seconds: number) {
		if (state.src !== src || !audio || !Number.isFinite(seconds)) return;
		const limit =
			Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : state.duration;
		const clamped = Math.max(0, limit > 0 ? Math.min(seconds, limit) : seconds);
		audio.currentTime = clamped;
		emit({ currentTime: clamped });
	}

	function dispose() {
		stop();
		if (audio) {
			audio.removeEventListener('loadedmetadata', onLoadedMetadata);
			audio.removeEventListener('timeupdate', onTimeUpdate);
			audio.removeEventListener('play', onPlay);
			audio.removeEventListener('pause', onPause);
			audio.removeEventListener('ended', onEnded);
			audio.removeEventListener('error', onError);
			audio = undefined;
		}
	}

	return {
		get snapshot() {
			return state;
		},
		toggle,
		seek,
		stop,
		dispose
	};
}

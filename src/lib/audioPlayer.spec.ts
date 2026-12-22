import { describe, expect, it, vi } from 'vitest';
import {
	createAudioController,
	formatAudioTime,
	MAX_BLOB_AUDIO_BYTES,
	type AudioElementLike,
	type AudioSnapshot
} from './audioPlayer.ts';

function fakeAudio() {
	const listeners = new Map<string, Set<() => void>>();
	const el: AudioElementLike & {
		removedAttrs: string[];
		loadCalls: number;
		playCalls: number;
		pauseCalls: number;
		trigger: (event: string) => void;
	} = {
		src: '',
		currentTime: 0,
		duration: 0,
		preload: '',
		removedAttrs: [],
		loadCalls: 0,
		playCalls: 0,
		pauseCalls: 0,
		play() {
			this.playCalls++;
			return Promise.resolve();
		},
		pause() {
			this.pauseCalls++;
		},
		load() {
			this.loadCalls++;
		},
		removeAttribute(name: string) {
			this.removedAttrs.push(name);
			if (name === 'src') this.src = '';
		},
		addEventListener(type: string, fn: () => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(fn);
		},
		removeEventListener(type: string, fn: () => void) {
			listeners.get(type)?.delete(fn);
		},
		trigger(event: string) {
			for (const fn of listeners.get(event) ?? []) fn();
		}
	};
	return el;
}

describe('formatAudioTime', () => {
	it('formats minutes, seconds, and hours safely', () => {
		expect(formatAudioTime(0)).toBe('0:00');
		expect(formatAudioTime(5)).toBe('0:05');
		expect(formatAudioTime(83.9)).toBe('1:23');
		expect(formatAudioTime(3665)).toBe('1:01:05');
		expect(formatAudioTime(-4)).toBe('0:00');
		expect(formatAudioTime(Number.NaN)).toBe('0:00');
	});
});

describe('createAudioController', () => {
	it('uses a single audio element, revokes blob URLs on switch/end, and clears src', async () => {
		let created = 0;
		const el = fakeAudio();
		let urlSeq = 0;
		const revoked: string[] = [];
		const updates: AudioSnapshot[] = [];

		const fetchImpl = vi.fn(async () => new Response(new Uint8Array([1, 2, 3])));
		const ctrl = createAudioController({
			createAudio: () => {
				created++;
				return el;
			},
			fetchImpl: fetchImpl as unknown as typeof fetch,
			createObjectURL: () => `blob:audio-${++urlSeq}`,
			revokeObjectURL: (url) => revoked.push(url),
			onUpdate: (snap) => updates.push(snap)
		});

		await ctrl.toggle('/api/messages/file?m=1', { bytes: 1024, duration: 12 });
		expect(created).toBe(1);
		expect(ctrl.snapshot.src).toBe('/api/messages/file?m=1');
		expect(ctrl.snapshot.status).toBe('playing');
		expect(el.src).toBe('blob:audio-1');

		// Pause and resume same note without refetching
		await ctrl.toggle('/api/messages/file?m=1');
		expect(ctrl.snapshot.status).toBe('paused');
		await ctrl.toggle('/api/messages/file?m=1');
		expect(ctrl.snapshot.status).toBe('playing');
		expect(fetchImpl).toHaveBeenCalledTimes(1);

		// Switch to another voice note: stops first, clears src, revokes blob
		await ctrl.toggle('/api/messages/file?m=2', { bytes: 2048, duration: 30 });
		expect(created).toBe(1);
		expect(revoked).toEqual(['blob:audio-1']);
		expect(el.removedAttrs).toContain('src');
		expect(el.loadCalls).toBeGreaterThanOrEqual(1);
		expect(el.src).toBe('blob:audio-2');

		// Ending releases decoder & revokes second blob
		el.trigger('ended');
		expect(revoked).toEqual(['blob:audio-1', 'blob:audio-2']);
		expect(ctrl.snapshot.status).toBe('idle');
		expect(ctrl.snapshot.src).toBeNull();
	});

	it('streams directly for audio larger than MAX_BLOB_AUDIO_BYTES', async () => {
		const el = fakeAudio();
		const fetchImpl = vi.fn();
		const ctrl = createAudioController({
			createAudio: () => el,
			fetchImpl: fetchImpl as unknown as typeof fetch,
			createObjectURL: () => 'blob:unused',
			revokeObjectURL: () => {},
			onUpdate: () => {}
		});

		await ctrl.toggle('/api/messages/file?big=1', { bytes: MAX_BLOB_AUDIO_BYTES + 1 });
		expect(fetchImpl).not.toHaveBeenCalled();
		expect(el.src).toBe('/api/messages/file?big=1');
		expect(ctrl.snapshot.status).toBe('playing');
	});

	it('stops only the matching source when stop(onlySrc) is called on unmount', async () => {
		const el = fakeAudio();
		const ctrl = createAudioController({
			createAudio: () => el,
			fetchImpl: (async () => new Response(new Uint8Array([1]))) as unknown as typeof fetch,
			createObjectURL: () => 'blob:a',
			revokeObjectURL: () => {},
			onUpdate: () => {}
		});

		await ctrl.toggle('/api/messages/file?m=1');
		ctrl.stop('/api/messages/file?m=other');
		expect(ctrl.snapshot.status).toBe('playing');

		ctrl.stop('/api/messages/file?m=1');
		expect(ctrl.snapshot.status).toBe('idle');
	});

	it('reports error and releases resources when fetch fails', async () => {
		const el = fakeAudio();
		const ctrl = createAudioController({
			createAudio: () => el,
			fetchImpl: (async () => new Response('missing', { status: 404 })) as unknown as typeof fetch,
			createObjectURL: () => 'blob:never',
			revokeObjectURL: () => {},
			onUpdate: () => {}
		});

		await ctrl.toggle('/api/messages/file?missing=1');
		expect(ctrl.snapshot.status).toBe('error');
		expect(ctrl.snapshot.error).toBe(true);
		expect(el.src).toBe('');
	});
});

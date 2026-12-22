/**
 * Calm, synthesized Web Audio notification chimes (no external audio files required).
 * Browsers allow audio playback once the user has interacted with the page.
 */
import type { AlertTone } from './alerts.ts';

let ctx: AudioContext | undefined;
let suspendTimer: ReturnType<typeof setTimeout> | undefined;
let pagehideBound = false;

function closeContext() {
	clearTimeout(suspendTimer);
	suspendTimer = undefined;
	if (!ctx) return;
	const current = ctx;
	ctx = undefined;
	if (current.state !== 'closed') void current.close().catch(() => {});
}

function scheduleSuspend(delayMs = 1500) {
	clearTimeout(suspendTimer);
	suspendTimer = setTimeout(() => {
		suspendTimer = undefined;
		if (ctx && ctx.state === 'running') void ctx.suspend().catch(() => {});
	}, delayMs);
}

function getContext(): AudioContext | undefined {
	if (typeof window === 'undefined') return undefined;
	const AudioCtx =
		window.AudioContext ??
		(window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
	if (!AudioCtx) return undefined;
	if (!ctx || ctx.state === 'closed') ctx = new AudioCtx();
	if (!pagehideBound) {
		pagehideBound = true;
		window.addEventListener('pagehide', closeContext);
	}
	clearTimeout(suspendTimer);
	if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
	return ctx;
}

/** Call on the first user gesture so future incoming alerts can chime smoothly. */
export function unlockAudio(): boolean {
	const c = getContext();
	if (c) scheduleSuspend(500);
	return !!c && c.state !== 'closed';
}

function playNote(
	c: AudioContext,
	freq: number,
	startOffset: number,
	duration: number,
	peakGain: number,
	type: OscillatorType = 'sine'
) {
	const osc = c.createOscillator();
	const gain = c.createGain();
	const start = c.currentTime + startOffset;

	osc.type = type;
	osc.frequency.setValueAtTime(freq, start);

	gain.gain.setValueAtTime(0.0001, start);
	gain.gain.exponentialRampToValueAtTime(peakGain, start + 0.015);
	gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);

	osc.connect(gain);
	gain.connect(c.destination);
	osc.onended = () => {
		osc.disconnect();
		gain.disconnect();
	};
	osc.start(start);
	osc.stop(start + duration + 0.02);
}

export function playAlertSound(tone: AlertTone): boolean {
	const c = getContext();
	if (!c) return false;
	try {
		if (tone === 'gentle') {
			// Soft warm major-third marimba interval (D5 -> F#5)
			playNote(c, 587.33, 0, 0.22, 0.14, 'sine');
			playNote(c, 739.99, 0.09, 0.32, 0.12, 'sine');
		} else if (tone === 'chime') {
			// Bright crisp bell interval (E5 -> B5)
			playNote(c, 659.25, 0, 0.26, 0.13, 'triangle');
			playNote(c, 987.77, 0.11, 0.38, 0.11, 'sine');
		} else {
			// Subtle single bubble pop (G5 rising slightly)
			const osc = c.createOscillator();
			const gain = c.createGain();
			const start = c.currentTime;
			osc.type = 'sine';
			osc.frequency.setValueAtTime(520, start);
			osc.frequency.exponentialRampToValueAtTime(840, start + 0.08);
			gain.gain.setValueAtTime(0.0001, start);
			gain.gain.exponentialRampToValueAtTime(0.16, start + 0.01);
			gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
			osc.connect(gain);
			gain.connect(c.destination);
			osc.onended = () => {
				osc.disconnect();
				gain.disconnect();
			};
			osc.start(start);
			osc.stop(start + 0.16);
		}
		scheduleSuspend(1500);
		return true;
	} catch {
		return false;
	}
}

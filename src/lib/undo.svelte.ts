/** One chance to take back the last thing that removed, closed, or moved something. */
import { untrack } from 'svelte';

export type UndoTone = 'default' | 'done';

export interface UndoOffer {
	id: number;
	label: string;
	run: () => void;
	tone: UndoTone;
	durationMs: number;
}

const DEFAULT_DURATION_MS = 10_000;

export const undo = $state<{ offer?: UndoOffer; paused: boolean; inlineHost: number }>({
	paused: false,
	inlineHost: 0
});

/** When a modal dialog renders the Undo bar inline, suppress the background fixed toast. */
export function claimInlineUndo(): () => void {
	untrack(() => {
		undo.inlineHost += 1;
	});
	return () => {
		untrack(() => {
			undo.inlineHost = Math.max(0, undo.inlineHost - 1);
		});
	};
}

let nextId = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
let startedAt = 0;
let remainingMs = DEFAULT_DURATION_MS;

function arm(ms: number) {
	clearTimeout(timer);
	startedAt = Date.now();
	remainingMs = Math.max(0, ms);
	timer = setTimeout(dismissUndo, remainingMs);
}

export function offerUndo(
	label: string,
	run: () => void,
	options?: { tone?: UndoTone; durationMs?: number }
) {
	const durationMs = options?.durationMs ?? DEFAULT_DURATION_MS;
	undo.paused = false;
	undo.offer = {
		id: ++nextId,
		label,
		run,
		tone: options?.tone ?? 'default',
		durationMs
	};
	arm(durationMs);
}

export function pauseUndo() {
	if (!undo.offer || undo.paused) return;
	undo.paused = true;
	clearTimeout(timer);
	remainingMs = Math.max(400, remainingMs - (Date.now() - startedAt));
}

export function resumeUndo() {
	if (!undo.offer || !undo.paused) return;
	undo.paused = false;
	arm(remainingMs);
}

export function dismissUndo() {
	clearTimeout(timer);
	timer = undefined;
	undo.paused = false;
	undo.offer = undefined;
}

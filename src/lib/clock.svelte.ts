/**
 * Shared visibility-aware minute clock for relative timestamps ("5m", "Due today", snooze waking).
 * Replaces per-component 60s intervals and pauses completely while the tab is hidden.
 */
export const clock = $state({ now: new Date() });

/** Call once while the root layout is mounted. */
export function startClock() {
	$effect(() => {
		let timer: ReturnType<typeof setInterval> | undefined;
		const tick = () => {
			clock.now = new Date();
		};
		const syncVisibility = () => {
			if (document.visibilityState === 'visible') {
				tick();
				timer ??= setInterval(tick, 60_000);
			} else if (timer) {
				clearInterval(timer);
				timer = undefined;
			}
		};
		syncVisibility();
		document.addEventListener('visibilitychange', syncVisibility);
		return () => {
			document.removeEventListener('visibilitychange', syncVisibility);
			if (timer) clearInterval(timer);
		};
	});
}

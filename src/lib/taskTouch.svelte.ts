/**
 * Lightweight client-side timestamps for tasks whose status changed during this session,
 * allowing InboxList to gently surface tasks that just changed status without requiring
 * a backend schema change.
 */
const RECENT_MS = 24 * 60 * 60 * 1000;

export const taskTouched = $state<Record<string, number>>({});

export function markTaskTouched(taskId: string) {
	const now = Date.now();
	taskTouched[taskId] = now;
	const cutoff = now - RECENT_MS;
	for (const [id, at] of Object.entries(taskTouched)) {
		if (at < cutoff) delete taskTouched[id];
	}
}

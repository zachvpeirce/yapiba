/** A date box opens its calendar wherever it is clicked, not only on the small icon. */
export function openCalendar(from: Event | HTMLInputElement) {
	const box = from instanceof Event ? (from.currentTarget as HTMLInputElement) : from;
	try {
		box.showPicker?.();
	} catch {
		// A browser may refuse; the box can still be typed into.
	}
}

/** For a date box that has just been asked for: ready to type in, calendar open. */
export function openNow(box: HTMLInputElement) {
	box.focus();
	openCalendar(box);
}

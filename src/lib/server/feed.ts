/** Tells open screens that messages changed. It carries nothing: they ask for what they show. */
type Screen = { changed(): void; end(): void };

// Kept on globalThis so a dev-server reload keeps the screens already listening.
const held = globalThis as { yapScreens?: Set<Screen> };
const screens = (held.yapScreens ??= new Set<Screen>());

export function watch(screen: Screen) {
	screens.add(screen);
	return () => void screens.delete(screen);
}

export const announce = () => screens.forEach((s) => s.changed());

/** When the server is stopping, so open screens do not keep it waiting. */
export const endFeed = () => screens.forEach((s) => s.end());

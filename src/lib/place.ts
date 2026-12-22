/**
 * Where you were on a person's two tabs, so going between Messages and Profile loses nothing.
 * Kept for one person at a time and forgotten once you move to someone else.
 */
import type { ChatPage } from './inbox.ts';
import type { Channel } from './types.ts';

export type ChatPlace = {
	shown: ChatPage;
	filter: 'all' | Channel;
	picked: string;
	/** Unset when you were at the newest message, which is where you go back to. */
	top?: number;
};

type Place = { id: string; chat?: ChatPlace; profileTop?: number };

let place: Place | undefined;

/** The place kept for this person, starting a new one for someone else. */
export function placeFor(id: string): Place {
	if (place?.id !== id) place = { id };
	return place;
}

/** Called on every change of screen. */
export function forgetPlaceUnless(id: string | undefined) {
	if (place && place.id !== id) place = undefined;
}

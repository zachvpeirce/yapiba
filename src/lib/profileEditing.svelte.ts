/**
 * The one profile being edited. Kept outside the screen, so a look at their messages does not
 * lose it, and the question before leaving it is asked from anywhere.
 */
import { goto } from '$app/navigation';
import { resolve } from '$app/paths';
import { page } from '$app/state';
import { isChanged, type ProfileDraft } from './profileEdit.ts';
import type { Person } from './types.ts';

/** What you have typed, and the contact as it was when you started. */
export type ProfileEdit = {
	draft: ProfileDraft;
	base: Person;
	/** Why the last Save did not happen. */
	refused?: string;
};

export const editing = $state<{ open?: ProfileEdit }>({});

/** Brings back a form you closed, going to that person if you have moved on. */
export function reopen(edit: ProfileEdit) {
	const { open } = editing;
	// What you are typing now is not replaced.
	if (open && open.base.id !== edit.base.id && isChanged(open.draft, open.base)) return;
	editing.open = edit;
	const id = edit.base.id;
	const path = page.url.pathname.startsWith(resolve('/people'))
		? resolve('/people/[id]', { id })
		: resolve('/thread/[id]/profile', { id });
	if (page.url.pathname !== path) goto(path);
}

/** Before a change of screen: false to stay, where you would rather not lose what you typed. */
export function mayLeave(toPerson: string | undefined, unloading: boolean) {
	const { open } = editing;
	if (!open || (!unloading && toPerson === open.base.id)) return true;
	if (isChanged(open.draft, open.base)) {
		// The browser asks in its own words when the page is closing.
		if (unloading || !confirm('Discard your changes to this profile?')) return false;
	}
	if (!unloading) editing.open = undefined;
	return true;
}

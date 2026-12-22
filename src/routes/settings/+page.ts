import { resolve } from '$app/paths';
import { redirect } from '@sveltejs/kit';

// Settings has no front page of its own: it opens on its first section.
export function load() {
	redirect(307, resolve('/settings/channels'));
}

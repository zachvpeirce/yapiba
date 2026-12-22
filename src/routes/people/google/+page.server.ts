import { resolve } from '$app/paths';
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

/** Google Contacts sync now lives inside Settings; redirect older links cleanly. */
export const load: PageServerLoad = () => {
	redirect(302, resolve('/settings/contacts'));
};

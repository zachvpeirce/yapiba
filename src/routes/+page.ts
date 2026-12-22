import { resolve } from '$app/paths';
import { redirect } from '@sveltejs/kit';
import { general } from '#lib/general.ts';
import type { PageLoad } from './$types';

// The task board unless the owner chose otherwise, so what needs doing is seen first.
export const load: PageLoad = async ({ parent }) => {
	// The layout puts the settings in force.
	await parent();
	redirect(307, resolve(general().startScreen === 'messages' ? '/messages' : '/tasks'));
};

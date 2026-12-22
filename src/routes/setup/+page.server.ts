import { dev } from '$app/env';
import { requireOwner } from '#lib/server/access.ts';
import { getDb } from '#lib/server/db/index.ts';
import { setupSteps } from '#lib/server/setup/index.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async (event) => {
	const who = requireOwner(event);
	return {
		steps: await setupSteps(await getDb(dev), who.ownerId),
		practice: !!process.env.YAP_SAMPLE
	};
};

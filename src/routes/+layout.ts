import { setGeneral } from '#lib/general.ts';
import '#lib/zoneWatch.svelte.ts';
import type { LayoutLoad } from './$types';

// The screens keep one shared copy of your records. Rendering them on the server would
// share that copy between visitors, so screens render in the browser only.
export const ssr = false;

// In force before any screen is drawn, and again whenever the server is re-read.
export const load: LayoutLoad = ({ data }) => {
	if (data.general) setGeneral(data.general);
	return data;
};

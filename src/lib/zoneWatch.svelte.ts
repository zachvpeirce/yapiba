/** Screens that read the time zone redraw when it changes. Imported for its effect, in the browser. */
import { untrack } from 'svelte';
import { watchZone } from './general.ts';

let version = $state(0);

watchZone({
	read: () => void version,
	zoneChanged: () => untrack(() => (version += 1))
});

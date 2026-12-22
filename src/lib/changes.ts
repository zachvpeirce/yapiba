/** Works out what to save by comparing records with what the server last had. */
import type { Change, Kind } from './server/records.ts';

type Records = { people: { id: string }[]; tasks: { id: string }[] };

export type Saved = Map<string, { json: string; version: number }>;

export const keyOf = (kind: Kind, id: string) => `${kind}:${id}`;

/** Fast check without JSON.parse, used by reactive watchers to arm the save debounce. */
export function hasPendingKind(kind: Kind, list: { id: string }[], saved: Saved): boolean {
	let dirty = false;
	for (const record of list) {
		const key = keyOf(kind, record.id);
		const json = JSON.stringify(record);
		if (saved.get(key)?.json !== json) dirty = true;
	}
	return dirty;
}

export function pending(records: Records, saved: Saved) {
	const found: (Change & { key: string; json: string })[] = [];
	const look = (kind: Kind, list: { id: string }[]) => {
		for (const record of list) {
			const key = keyOf(kind, record.id);
			const json = JSON.stringify(record);
			const had = saved.get(key);
			if (had?.json === json) continue;
			found.push({ key, json, kind, version: had?.version ?? 0, record: JSON.parse(json) });
		}
	};
	look('person', records.people);
	look('task', records.tasks);
	return found;
}

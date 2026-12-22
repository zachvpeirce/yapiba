/** A pretend Google, in memory, for tests. Made-up contacts only. */
import type { GooglePerson } from '../../google.ts';
import { GoogleError, type GoogleApi } from './api.ts';

export function standIn(contacts: GooglePerson[] = []) {
	let version = 0;
	let next = 100;
	const people = new Map<string, GooglePerson>();
	const changed = new Map<string, number>();
	const groups: Record<string, string> = {};
	const writes: string[] = [];

	function put(person: GooglePerson) {
		const name = person.resourceName ?? `people/c${next++}`;
		version++;
		const stored = structuredClone({ ...person, resourceName: name, etag: `e${version}` });
		people.set(name, stored);
		changed.set(name, version);
		return structuredClone(stored);
	}
	contacts.forEach(put);

	const api: GoogleApi = {
		async listContacts(syncToken) {
			if (syncToken === 'expired') throw new GoogleError(400, 'EXPIRED_SYNC_TOKEN');
			const since = Number(syncToken ?? 0);
			const list = [...people.values()].filter(
				(p) => changed.get(p.resourceName!)! > since && (syncToken || !p.metadata?.deleted)
			);
			return { people: structuredClone(list), syncToken: String(version) };
		},
		listGroups: async () => ({ ...groups }),
		async createGroup(name) {
			const id = `contactGroups/g${next++}`;
			groups[id] = name;
			writes.push('createGroup');
			return id;
		},
		getContact: async (name) => structuredClone(people.get(name)!),
		async createContact(body) {
			writes.push('create');
			return put(body as GooglePerson);
		},
		async updateContact(name, body, fields) {
			const current = people.get(name)!;
			if ((body as GooglePerson).etag !== current.etag) {
				throw new GoogleError(400, 'failedPrecondition');
			}
			writes.push(`update ${name} ${fields.join(',')}`);
			const updated: Record<string, unknown> = { ...current };
			for (const f of fields) updated[f] = (body as Record<string, unknown>)[f];
			return put(updated);
		}
	};

	return {
		api,
		writes,
		get: (name: string) => people.get(name)!,
		all: () => [...people.values()],
		/** As if edited on a phone. */
		edit: (name: string, change: Partial<GooglePerson>) => put({ ...people.get(name)!, ...change }),
		add: put,
		remove: (name: string) => put({ resourceName: name, metadata: { deleted: true } })
	};
}

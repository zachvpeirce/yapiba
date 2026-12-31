/** What a search box finds, asked of the server as you type (`server/search.ts`). */
import type { Found, Want } from './server/search.ts';

/** Long enough that a word being typed is not asked about letter by letter. */
const PAUSE = 120;

type Answer = {
	of: string;
	people: Map<string, number>;
	tasks: Set<string>;
	groups: Set<string>;
};

async function ask(query: string, want: Want[]): Promise<Found> {
	const response = await fetch('/api/search', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ query, want })
	});
	if (!response.ok) throw new Error(String(response.status));
	return response.json();
}

/**
 * Call while a component is being set up. The last answer stays until the next one comes, so a
 * list does not flicker; each part is undefined while there is nothing to go by.
 */
export function finder(typed: () => string, want: Want[]) {
	let answer = $state.raw<Answer>();
	const query = $derived(typed().trim());
	const current = $derived(query ? answer : undefined);

	$effect(() => {
		const wanted = query;
		if (!wanted) {
			answer = undefined;
			return;
		}
		let stale = false;
		const timer = setTimeout(() => {
			ask(wanted, want)
				.catch((): Found => ({ people: [], tasks: [], groups: [] }))
				.then((found) => {
					if (stale) return;
					answer = {
						of: wanted,
						people: new Map(found.people.map((p) => [p.id, p.rank])),
						tasks: new Set(found.tasks),
						groups: new Set(found.groups)
					};
				});
		}, PAUSE);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	});

	return {
		/** What the results are for; '' while there are none. */
		get of() {
			return current?.of ?? '';
		},
		/** The words typed have not been answered yet, so Enter should not act on a result. */
		get waiting() {
			return !!query && current?.of !== query;
		},
		/** Each person found, and how close: lower is closer. */
		get people() {
			return current?.people;
		},
		get tasks() {
			return current?.tasks;
		},
		get groups() {
			return current?.groups;
		}
	};
}

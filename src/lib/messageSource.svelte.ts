/** Which source messages come from, as Settings and setup see it. Owner only. */
import type { SourceStatus } from './server/source.ts';
import { sync } from './sync.svelte.ts';

export type SourceId = SourceStatus['source'];
export const SOURCE_NAMES: Record<SourceId, string> = { beeper: 'Beeper', matrix: 'Matrix' };

export const messageSource = $state({
	status: undefined as SourceStatus | undefined,
	/** Asking failed, so nothing is known. */
	unreachable: false
});

const ADDRESS = '/settings/channels/source';

function take(status: SourceStatus) {
	messageSource.status = status;
	messageSource.unreachable = false;
	if (!status.sample) sync.canSend = status.canSend;
}

export async function loadSource() {
	try {
		const response = await fetch(ADDRESS);
		if (!response.ok) throw new Error(String(response.status));
		take(await response.json());
	} catch {
		messageSource.unreachable = true;
	}
}

/** Sends one change. Throws words that are safe to show. */
export async function askSource(body: Record<string, unknown>): Promise<{ userId?: string }> {
	let response: Response;
	try {
		response = await fetch(ADDRESS, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
	} catch {
		throw new Error('Yapiba could not be reached. Try again in a moment.');
	}
	const answer = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(answer.problem ?? 'That did not work. Try again.');
	if (answer.source) take(answer);
	return answer;
}

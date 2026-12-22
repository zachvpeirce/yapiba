/** The few People API calls the sync needs. Nothing here deletes a contact. */
import type { GooglePerson } from '../../google.ts';

export type GoogleApi = {
	/** Everything, or only what changed since `syncToken`. */
	listContacts(syncToken?: string): Promise<{ people: GooglePerson[]; syncToken?: string }>;
	/** The user's own labels: resource name to name. */
	listGroups(): Promise<Record<string, string>>;
	createGroup(name: string): Promise<string>;
	getContact(resourceName: string): Promise<GooglePerson>;
	createContact(body: object): Promise<GooglePerson>;
	updateContact(resourceName: string, body: object, fields: string[]): Promise<GooglePerson>;
};

export class GoogleError extends Error {
	constructor(
		readonly status: number,
		readonly reason: string
	) {
		super(`Google answered ${status}${reason ? ` (${reason})` : ''}`);
	}
}

/** Sync tokens last 7 days. */
export const isExpiredToken = (e: unknown) =>
	e instanceof GoogleError && (e.status === 410 || e.reason === 'EXPIRED_SYNC_TOKEN');

/** The contact changed since we read it. */
export const isStale = (e: unknown) =>
	e instanceof GoogleError && /failedPrecondition|FAILED_PRECONDITION/.test(e.reason);

const PERSON_FIELDS = [
	'names',
	'nicknames',
	'phoneNumbers',
	'emailAddresses',
	'addresses',
	'organizations',
	'urls',
	'birthdays',
	'biographies',
	'memberships',
	'userDefined',
	'clientData',
	'metadata'
].join(',');

/** Contact data only. Profile data merged in would otherwise be written back to the contact. */
const SOURCE = 'READ_SOURCE_TYPE_CONTACT';

export function googleApi(accessToken: () => Promise<string>, base: string): GoogleApi {
	async function call<T>(
		path: string,
		query: Record<string, string>,
		method = 'GET',
		body?: object
	): Promise<T> {
		const url = `${base}/v1/${path}?${new URLSearchParams(query)}`;
		const response = await fetch(url, {
			method,
			headers: {
				authorization: `Bearer ${await accessToken()}`,
				...(body && { 'content-type': 'application/json' })
			},
			body: body && JSON.stringify(body),
			signal: AbortSignal.timeout(30_000)
		});
		if (!response.ok) {
			const error = (await response.json().catch(() => null))?.error;
			const reason =
				error?.details?.find((d: { reason?: string }) => d.reason)?.reason ?? error?.status ?? '';
			// Only the reason: Google's messages can repeat contact details.
			throw new GoogleError(response.status, String(reason));
		}
		return response.json();
	}

	const read = { personFields: PERSON_FIELDS, sources: SOURCE };

	return {
		async listContacts(syncToken) {
			const people: GooglePerson[] = [];
			let pageToken = '';
			for (;;) {
				const page = await call<{
					connections?: GooglePerson[];
					nextPageToken?: string;
					nextSyncToken?: string;
				}>('people/me/connections', {
					...read,
					pageSize: '1000',
					requestSyncToken: 'true',
					...(syncToken && { syncToken }),
					...(pageToken && { pageToken })
				});
				people.push(...(page.connections ?? []));
				if (!page.nextPageToken) return { people, syncToken: page.nextSyncToken };
				pageToken = page.nextPageToken;
			}
		},
		async listGroups() {
			const groups: Record<string, string> = {};
			let pageToken = '';
			do {
				const page = await call<{
					contactGroups?: { resourceName: string; name: string; groupType: string }[];
					nextPageToken?: string;
				}>('contactGroups', { pageSize: '1000', ...(pageToken && { pageToken }) });
				for (const g of page.contactGroups ?? []) {
					if (g.groupType === 'USER_CONTACT_GROUP') groups[g.resourceName] = g.name;
				}
				pageToken = page.nextPageToken ?? '';
			} while (pageToken);
			return groups;
		},
		async createGroup(name) {
			const made = await call<{ resourceName: string }>('contactGroups', {}, 'POST', {
				contactGroup: { name }
			});
			return made.resourceName;
		},
		getContact: (resourceName) => call(resourceName, read),
		createContact: (body) => call('people:createContact', read, 'POST', body),
		updateContact: (resourceName, body, fields) =>
			call(
				`${resourceName}:updateContact`,
				{ ...read, updatePersonFields: fields.join(',') },
				'PATCH',
				body
			)
	};
}

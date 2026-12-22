/** Turns one Google People API record into Yapiba's contact fields. Pure; no network. */
import { emptyContact, type ContactFields, type Labelled } from './contact.ts';

type Meta = {
	metadata?: {
		primary?: boolean;
		sourcePrimary?: boolean;
		source?: { type?: string; id?: string };
	};
};
type KeyValue = Meta & { key?: string; value?: string };
type GoogleValue = Meta & { value?: string; type?: string; canonicalForm?: string };

/** Only the parts of the record we read. Anything else it holds is passed through untouched. */
export type GooglePerson = {
	resourceName?: string;
	etag?: string;
	metadata?: {
		deleted?: boolean;
		previousResourceNames?: string[];
		sources?: { type?: string; id?: string; etag?: string }[];
	};
	names?: (Meta & {
		honorificPrefix?: string;
		givenName?: string;
		middleName?: string;
		familyName?: string;
		honorificSuffix?: string;
		unstructuredName?: string;
	})[];
	nicknames?: (Meta & { value?: string })[];
	phoneNumbers?: GoogleValue[];
	emailAddresses?: GoogleValue[];
	urls?: GoogleValue[];
	addresses?: (Meta & { formattedValue?: string; type?: string })[];
	organizations?: (Meta & { name?: string; title?: string; department?: string })[];
	birthdays?: (Meta & { date?: { year?: number; month?: number; day?: number } })[];
	biographies?: (Meta & { value?: string; contentType?: string })[];
	memberships?: { contactGroupMembership?: { contactGroupResourceName?: string } }[];
	/** Custom fields, shown and editable in Google Contacts. */
	userDefined?: KeyValue[];
	/** Hidden data belonging to apps. */
	clientData?: KeyValue[];
};

export type Imported = {
	fields: ContactFields;
	/** Needed to match the same contact again later. */
	source: { resourceName?: string; etag?: string };
};

/** The item Google marks primary, else the first. */
export const main = <T extends Meta>(items?: T[]) =>
	items?.find((i) => i.metadata?.primary) ?? items?.[0];

const labelled = (items: GoogleValue[] = []): Labelled[] =>
	items.flatMap((i) =>
		i.value
			? [{ value: i.value, type: i.type, primary: i.metadata?.primary, e164: i.canonicalForm }]
			: []
	);

/** `groupNames` maps a contact group's resource name to the label the user gave it. */
export function fromGoogle(
	person: GooglePerson,
	groupNames: Record<string, string> = {}
): Imported {
	const name = main(person.names);
	const structured = {
		prefix: name?.honorificPrefix,
		given: name?.givenName,
		middle: name?.middleName,
		family: name?.familyName,
		suffix: name?.honorificSuffix
	};
	const date = main(person.birthdays)?.date;

	return {
		fields: {
			...emptyContact(),
			name: Object.values(structured).some(Boolean)
				? structured
				: { given: name?.unstructuredName },
			nickname: main(person.nicknames)?.value,
			phones: labelled(person.phoneNumbers),
			emails: labelled(person.emailAddresses),
			urls: labelled(person.urls),
			addresses: (person.addresses ?? []).flatMap((a) =>
				a.formattedValue ? [{ formatted: a.formattedValue, type: a.type }] : []
			),
			organizations: (person.organizations ?? []).map((o) => ({
				name: o.name,
				title: o.title,
				department: o.department
			})),
			// Group names must be looked up; unknown ones (including system groups) are skipped.
			labels: (person.memberships ?? []).flatMap((m) => {
				const label = groupNames[m.contactGroupMembership?.contactGroupResourceName ?? ''];
				return label ? [label] : [];
			}),
			// Google uses 0 for "not given".
			birthday:
				date?.month && date.day
					? { month: date.month, day: date.day, year: date.year || undefined }
					: undefined,
			googleNote: main(person.biographies)?.value
		},
		source: { resourceName: person.resourceName, etag: person.etag }
	};
}

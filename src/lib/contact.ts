/**
 * Contact fields that mirror Google's People API `Person`, so an import is a straight copy.
 * https://developers.google.com/people/api/rest/v1/people
 */

export type Name = {
	prefix?: string; // honorificPrefix
	given?: string; // givenName
	middle?: string; // middleName
	family?: string; // familyName
	suffix?: string; // honorificSuffix
};

/** Phone numbers, email addresses and websites share this shape. */
export type Labelled = {
	value: string;
	/** Google's `type`: home, work, mobile, or the user's own label. */
	type?: string;
	primary?: boolean;
	/** Phones only: Google's `canonicalForm` (+15555550101), for matching message senders. */
	e164?: string;
};

export type Address = { formatted: string; type?: string };

export type Organization = { name?: string; title?: string; department?: string };

/** One per contact in Google. The year may be unknown. */
export type Birthday = { month: number; day: number; year?: number };

/** Everything an import may set. Yapiba's own fields are deliberately not here. */
export type ContactFields = {
	name: Name;
	nickname?: string;
	phones: Labelled[];
	emails: Labelled[];
	addresses: Address[];
	organizations: Organization[];
	urls: Labelled[];
	/** Google's contact groups ("labels" on screen). */
	labels: string[];
	birthday?: Birthday;
	/** Google's single notes box. Not the same as notes written in Yapiba. */
	googleNote?: string;
};

export function emptyContact(): ContactFields {
	return {
		name: {},
		phones: [],
		emails: [],
		addresses: [],
		organizations: [],
		urls: [],
		labels: []
	};
}

export function displayName(c: ContactFields): string {
	const { prefix, given, middle, family, suffix } = c.name;
	return (
		[prefix, given, middle, family, suffix].filter(Boolean).join(' ') ||
		c.nickname ||
		c.organizations[0]?.name ||
		c.emails[0]?.value ||
		c.phones[0]?.value ||
		'Unnamed'
	);
}

/** For names typed into quick add: the last word is the family name. */
export function splitName(full: string): Name {
	const words = full.trim().split(/\s+/);
	if (words.length < 2) return { given: words[0] };
	return { given: words.slice(0, -1).join(' '), family: words.at(-1) };
}

import { describe, expect, it } from 'vitest';
import { defaultGeneral, setGeneral } from './general.ts';
import {
	emptySynced,
	firstMerge,
	syncContacts,
	type ContactProvider,
	type ExternalContact,
	type SyncHost,
	type SyncLink,
	type Synced
} from './contacts-sync.ts';
import type { Person } from './types.ts';
import type { Db } from './server/db/index.ts';

// Bare numbers below are North American.
setGeneral({ ...defaultGeneral(), phoneCountry: 'US' });

const contact = (over: Partial<Synced>): Synced => ({ ...emptySynced(), ...over });

// Made-up contact.
const here = contact({
	name: { given: 'Sam' },
	nickname: 'S',
	phones: [{ value: '(555) 555-0100' }, { value: '555-555-0101' }],
	emails: [{ value: 'Sam@example.com' }]
});
const there = contact({
	name: { given: 'Samuel' },
	phones: [{ value: '+1 555 555 0100' }, { value: '555-555-0102' }],
	emails: [{ value: 'sam@example.com' }],
	googleNote: 'From the file'
});

describe('putting two records together the first time', () => {
	const numbers = (c: Synced) => c.phones.map((p) => p.value.slice(-4));

	it("takes the address book's lists and names with 'theirs'", () => {
		const merged = firstMerge(here, there, 'theirs');
		expect(merged).toMatchObject({ name: { given: 'Samuel' }, nickname: 'S' });
		expect(numbers(merged)).toEqual(['0100', '0102']);
	});

	it("keeps both lists with 'combine', without doubles", () => {
		const merged = firstMerge(here, there, 'combine');
		expect(merged.name.given).toBe('Samuel');
		expect(numbers(merged)).toEqual(['0100', '0101', '0102']);
		expect(merged.emails).toHaveLength(1);
	});

	it("only adds with 'fill'", () => {
		const merged = firstMerge(here, there, 'fill');
		expect(merged).toMatchObject({ name: { given: 'Sam' }, googleNote: 'From the file' });
		expect(numbers(merged)).toEqual(['0100', '0101', '0102']);
	});
});

describe('a provider that can only be read', () => {
	it('changes people here and never counts a write there', async () => {
		const people: Person[] = [];
		const links: SyncLink[] = [];
		const mine: Person = {
			...here,
			id: 'mine',
			name: { given: 'Alex' },
			phones: [],
			emails: [],
			tier: 'Friend',
			about: '',
			identities: [],
			notes: []
		};
		people.push(mine);
		const host: SyncHost = {
			people,
			links,
			importedTier: 'Dormant',
			keep: async () => 'saved',
			link: async (l) => void links.push(l)
		};
		const provider: ContactProvider = { id: 'vcard', pull: async () => [] };
		const found: ExternalContact[] = [{ id: 'v1', fields: there, raw: '' }];
		const report = await syncContacts(host, provider, found, {
			db: {} as Db,
			ownerId: 'o',
			firstLink: 'fill',
			newPersonId: (id) => `vcard-${id}`
		});
		expect(report).toMatchObject({ added: 1, created: 0, updatedThere: 0 });
	});
});

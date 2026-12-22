import { describe, expect, it } from 'vitest';
import { displayName, splitName } from './contact.ts';
import { fromGoogle } from './google.ts';

describe('importing a Google contact', () => {
	const imported = fromGoogle(
		{
			resourceName: 'people/c123',
			etag: 'abc',
			names: [{ givenName: 'Taylor', familyName: 'Example' }],
			phoneNumbers: [
				{ value: '(555) 555-0100', canonicalForm: '+15555550100', type: 'mobile' },
				{ type: 'home' }
			],
			emailAddresses: [{ value: 'taylor@example.com', metadata: { primary: true } }],
			birthdays: [{ date: { year: 0, month: 4, day: 2 } }],
			biographies: [{ value: 'Met at the park' }],
			memberships: [
				{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/a1' } },
				{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/myContacts' } }
			]
		},
		{ 'contactGroups/a1': 'Neighbors' }
	);

	it('copies names, numbers, emails, labels and the id for later matching', () => {
		expect(displayName(imported.fields)).toBe('Taylor Example');
		expect(imported.fields.phones).toHaveLength(1);
		expect(imported.fields.phones[0].e164).toBe('+15555550100');
		expect(imported.fields.emails[0].primary).toBe(true);
		expect(imported.fields.labels).toEqual(['Neighbors']);
		expect(imported.source.resourceName).toBe('people/c123');
		expect(imported.fields.googleNote).toBe('Met at the park');
	});

	it('treats a zero birth year as unknown', () => {
		expect(imported.fields.birthday).toEqual({ month: 4, day: 2, year: undefined });
	});

	it('never produces a nameless blank', () => {
		const onlyPhone = fromGoogle({ phoneNumbers: [{ value: '555-0111' }] });
		expect(displayName(onlyPhone.fields)).toBe('555-0111');
		expect(displayName(fromGoogle({}).fields)).toBe('Unnamed');
	});
});

describe('quick add', () => {
	it('splits a typed name', () => {
		expect(splitName('Mary Jane Watson')).toEqual({ given: 'Mary Jane', family: 'Watson' });
		expect(splitName(' Cher ')).toEqual({ given: 'Cher' });
	});
});

import { describe, expect, it } from 'vitest';
import { emptySynced, type Synced } from '../contacts-sync.ts';
import { toCsv } from './csv.ts';

// Made-up contacts.
const person = (fields: Partial<Synced>): Synced => ({ ...emptySynced(), ...fields });

const lines = (csv: string) => csv.slice(1).split('\r\n').slice(0, -1);

describe('contacts as CSV', () => {
	it('numbers a column for each item and lines up everyone under them', () => {
		const csv = toCsv([
			person({
				name: { given: 'Sam', family: 'Example' },
				phones: [{ value: '+1 555 555 0100', type: 'mobile' }],
				birthday: { month: 3, day: 4 },
				labels: ['Climbing', 'Neighbors']
			}),
			person({
				name: { given: 'Taylor' },
				emails: [{ value: 'taylor@example.com' }],
				phones: [{ value: '555-555-0101' }, { value: '555-555-0102', type: 'home' }],
				birthday: { month: 12, day: 30, year: 1990 },
				chatIds: [{ channel: 'Signal', value: 'taylor.ex' }]
			})
		]);
		expect(csv.startsWith('\uFEFF')).toBe(true);
		const [header, sam, taylor] = lines(csv).map((l) => l.split(','));
		expect(header.slice(9)).toEqual([
			'E-mail 1 - Label',
			'E-mail 1 - Value',
			'Phone 1 - Label',
			'Phone 1 - Value',
			'Phone 2 - Label',
			'Phone 2 - Value',
			'Custom Field 1 - Label',
			'Custom Field 1 - Value'
		]);
		const at = (row: string[], name: string) => row[header.indexOf(name)];
		expect(at(sam, 'Phone 1 - Value')).toBe('+1 555 555 0100');
		expect(at(sam, 'Birthday')).toBe('--03-04');
		expect(at(sam, 'Labels')).toBe('Climbing ::: Neighbors');
		expect(at(sam, 'E-mail 1 - Value')).toBe('');
		expect(at(taylor, 'Birthday')).toBe('1990-12-30');
		expect(at(taylor, 'Phone 2 - Value')).toBe('555-555-0102');
		expect(at(taylor, 'Custom Field 1 - Label')).toBe('Signal ID');
	});

	it('quotes what would break a row', () => {
		const csv = toCsv([person({ name: { given: 'A, "B"' }, googleNote: 'one\ntwo' })]);
		expect(csv).toContain('"A, ""B"""');
		expect(csv).toContain('"one\ntwo"');
	});

	it('keeps a spreadsheet from running a value', () => {
		for (const value of ['=1+1', '@SUM(A1)', '+cmd|x', '-2+HYPERLINK(A1)', '\tx']) {
			expect(toCsv([person({ nickname: value })])).toContain(`'${value}`);
		}
		expect(toCsv([person({ nickname: '+1 (555) 555-0100' })])).not.toContain("'");
	});

	it('is only a header with no one in it', () => {
		expect(lines(toCsv([]))).toHaveLength(1);
	});
});

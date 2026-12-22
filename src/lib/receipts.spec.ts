import { describe, expect, it } from 'vitest';
import { receiptOf, type ReceiptFields } from './receipts.ts';

const mine = { isSender: true };
const them = new Set(['@them']);
const of = (m: ReceiptFields) => receiptOf(m, them);

describe('what Beeper says about a message you sent', () => {
	it('is read when the other person is named as having seen it', () => {
		expect(of({ ...mine, seen: { '@them': true } })).toBe('read');
		expect(of({ ...mine, seen: { '@them': '2026-12-09T13:00:00Z' } })).toBe('read');
	});
	it('is not read from your own entry, or a bare seen that names nobody', () => {
		expect(of({ ...mine, seen: { '@me': true } })).toBeNull();
		expect(of({ ...mine, seen: true })).toBeNull();
		expect(of({ ...mine, seen: '2026-12-09T13:00:00Z' })).toBeNull();
		expect(of({ ...mine, seen: { '@them': false } })).toBeNull();
	});
	it('is delivered only when the other person is listed', () => {
		const to = (id: string) => ({
			...mine,
			sendStatus: { status: 'SUCCESS', deliveredToUsers: [id] }
		});
		expect(of(to('@them'))).toBe('delivered');
		expect(of(to('@me'))).toBe('sent');
		expect(of({ ...mine, sendStatus: { status: 'PENDING' } })).toBeNull();
	});
	it('says nothing about what others sent, or where Beeper is silent', () => {
		expect(of({ seen: { '@them': true } })).toBeNull();
		expect(of(mine)).toBeNull();
	});
});

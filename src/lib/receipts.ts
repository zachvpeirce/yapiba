/**
 * What Beeper says about how far a message you sent has got: `seen` and `sendStatus`. Kept apart
 * from the rule that "they wrote back, so they have read it", which the screens add on top.
 *
 * Only what is said about the other person counts. Beeper can put a bare `seen` on
 * nearly every sent message, even on networks with no read receipts and for people who have
 * turned theirs off, so a `seen` that does not name who saw it is ignored.
 * `scripts/receipt-shapes.mjs` shows what a Beeper actually sends.
 */
import type { Receipt } from './types.ts';

export type ReceiptFields = {
	isSender?: boolean;
	seen?: boolean | string | Record<string, boolean | string>;
	sendStatus?: { status?: string; deliveredToUsers?: string[] };
};

const yes = (value: unknown) => value === true || (typeof value === 'string' && value !== '');

/** `null` where Beeper says nothing. `others` are the ids in the chat that are not you. */
export function receiptOf(m: ReceiptFields, others: ReadonlySet<string>): Receipt | null {
	if (!m.isSender) return null;
	const seen = typeof m.seen === 'object' && m.seen !== null ? Object.entries(m.seen) : [];
	if (seen.some(([id, value]) => others.has(id) && yes(value))) return 'read';
	if (m.sendStatus?.deliveredToUsers?.some((id) => others.has(id))) return 'delivered';
	if (m.sendStatus?.status === 'SUCCESS') return 'sent';
	return null;
}

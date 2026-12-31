/**
 * Handles seen in messages, and which contact they belong to. Pure; no database.
 * See docs/MESSAGES.md.
 */
import { displayName } from './contact.ts';
import { general } from './general.ts';
import { phoneKey } from './contacts-sync.ts';
import type { Channel, Person } from './types.ts';

export type Seen = {
	/** The network's own id for them. */
	id: string;
	fullName?: string;
	username?: string;
	phoneNumber?: string;
};

export type Handle = { handle: string; normalised: string; name: string };

export const looksLikeNumber = (text: string) => /^\+?[\d\s().-]{7,}$/.test(text);

/** E.164, or nothing when it is not a full number. */
export function e164(value: string): string {
	// Without a + or a phone country, only a number long enough to carry its own code will do.
	const digits = value.replace(/\D/g, '');
	const unplaced = !value.trim().startsWith('+') && !general().phoneCountry;
	if (unplaced && (digits.length < 11 || digits.startsWith('0'))) return '';
	const key = phoneKey(value);
	return key.length >= 10 && key.length <= 15 ? `+${key}` : '';
}

/**
 * Google Voice ids hold the phone number. This is the only network where an id is read
 * that way. With several candidates, only one that the name agrees with is used.
 */
export function numberInId(id: string, name = ''): string {
	const runs = [...new Set(id.match(/\d{10,13}/g) ?? [])];
	// A run this long already carries its country code.
	const numbers = [...new Set(runs.map((r) => e164(r.length > 10 ? `+${r}` : r)).filter(Boolean))];
	if (looksLikeNumber(name)) {
		const end = name.replace(/\D/g, '').slice(-10);
		const agreed = numbers.filter((n) => n.endsWith(end));
		if (agreed.length === 1) return agreed[0];
	}
	return numbers.length === 1 ? numbers[0] : '';
}

export const username = (text: string) => text.trim().replace(/^@/, '').toLowerCase();

export function handleOf(channel: Channel, seen: Seen): Handle {
	const name = seen.fullName?.trim() ?? '';
	let phone = e164(seen.phoneNumber ?? '');
	if (!phone && channel === 'Google Voice') phone = numberInId(seen.id, name);
	// WhatsApp ids are not the number, but the name often is.
	if (!phone && (channel === 'Google Voice' || channel === 'WhatsApp') && looksLikeNumber(name)) {
		phone = e164(name);
	}
	if (phone) return { handle: phone, normalised: phone, name };
	if (seen.username) {
		return { handle: seen.username, normalised: username(seen.username), name };
	}
	return { handle: name || 'Unknown', normalised: `id:${seen.id}`, name };
}

const isPhone = (normalised: string) => /^\+\d+$/.test(normalised);

/** Whether a handle written on a contact is this one. */
export function sameHandle(written: string, normalised: string): boolean {
	return isPhone(normalised) ? e164(written) === normalised : username(written) === normalised;
}

export type Match = {
	/** Set only when it is safe to link without asking. */
	link?: string;
	/** Otherwise, who it might be. */
	candidates: string[];
};

/** Look-ups over every contact, built once for a whole run. */
export function contactIndex(people: Person[]) {
	const phones = new Map<string, Set<string>>();
	const channels = new Map<string, Set<string>>();
	const names = new Map<string, Set<string>>();
	const add = (map: Map<string, Set<string>>, key: string, id: string) => {
		if (key) map.set(key, (map.get(key) ?? new Set()).add(id));
	};
	for (const p of people) {
		for (const phone of p.phones) add(phones, e164(phone.e164 || phone.value), p.id);
		for (const i of p.identities) {
			if (!i.confirmed) continue;
			add(channels, `${i.channel}\n${e164(i.handle) || username(i.handle)}`, p.id);
		}
		add(names, displayName(p).trim().toLowerCase(), p.id);
	}

	/**
	 * A phone number, or a handle you wrote on the contact, links when exactly one contact
	 * has it. A name alone, or a number on two contacts, only suggests.
	 */
	return function match(
		channel: Channel,
		{ normalised, name }: Handle,
		rejected: string[] = []
	): Match {
		const written = channels.get(`${channel}\n${normalised}`) ?? new Set<string>();
		const hits = new Set([...written, ...(phones.get(normalised) ?? [])]);
		const [only] = hits;
		// Written on the contact after you said no counts as a new answer.
		if (hits.size === 1 && (written.has(only) || !rejected.includes(only))) {
			return { link: only, candidates: [] };
		}
		const maybe = hits.size
			? hits
			: looksLikeNumber(name)
				? []
				: (names.get(name.trim().toLowerCase()) ?? []);
		return { candidates: [...maybe].filter((id) => !rejected.includes(id)).slice(0, 5) };
	};
}

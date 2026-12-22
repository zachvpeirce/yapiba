/**
 * Starting a chat: which networks Yapiba can do it on, and how each person is found there. Only
 * networks that take a phone number or a username; on any other the chat is started in that
 * network's own app, and shows up here. Someone may be a saved contact, found by searching the
 * network the owner picked, or typed as a number. Pure.
 */
import { e164 } from './handles.ts';
import { displayName } from './contact.ts';
import type { Channel, Person } from './types.ts';

export type NewChatRule = {
	/** Whether a username finds someone too. A phone number always does. */
	username?: boolean;
	/** A group's name. */
	title: 'required' | 'optional' | 'none';
	titleMax?: number;
	/** The most people in a group, you not counted. */
	most?: number;
};

export const NEW_CHAT: Partial<Record<Channel, NewChatRule>> = {
	WhatsApp: { title: 'required', titleMax: 100 },
	Signal: { title: 'required', titleMax: 32 },
	Telegram: { username: true, title: 'required', titleMax: 255, most: 200 },
	'Google Messages': { title: 'optional', titleMax: 100 },
	'Google Voice': { title: 'none', most: 7 }
};

/** A group is several people; one is a one-to-one chat. */
export const isGroup = (people: unknown[]) => people.length > 1;

/** What finds someone on a network. */
export type Address = { phone?: string; username?: string };

/** Their main number, else the one Google calls primary, else the first. */
export function addressOf(who: Person, channel: Channel): Address | undefined {
	const rule = NEW_CHAT[channel];
	if (!rule) return undefined;
	const primary = who.phones.find((p) => p.primary) ?? who.phones[0];
	const phone = [who.mainNumber, primary?.e164 || primary?.value]
		.map((n) => (n ? e164(n) : ''))
		.find(Boolean);
	if (phone) return { phone };
	if (!rule.username) return undefined;
	const handle = who.identities.find((i) => i.channel === channel && i.handle.startsWith('@'));
	return handle && { username: handle.handle.slice(1) };
}

/** Someone who is not a saved contact: found on the network, or typed. */
export type Stranger = { name: string; phone?: string; username?: string };

/** Someone to start a chat with, saved or not, and how the network finds them. */
export type Recipient = { name: string; address?: Address };

/** Why these people cannot be started on this network, or nothing when they can. */
export function lacking(channel: Channel, who: Recipient[]): string | undefined {
	const rule = NEW_CHAT[channel];
	if (!rule) return `Start it in ${channel}. It will show up here.`;
	if (rule.most && who.length > rule.most) {
		return `A group on ${channel} takes at most ${rule.most} people here.`;
	}
	const missing = who.filter((w) => !w.address);
	if (missing.length) {
		const what = rule.username ? 'phone number or username' : 'phone number';
		return `No ${what} for ${missing.map((w) => w.name).join(', ')}.`;
	}
}

/** Why these saved contacts cannot be started on this network, or nothing when they can. */
export function cannotStart(channel: Channel, people: Person[]): string | undefined {
	return lacking(
		channel,
		people.map((p) => ({ name: displayName(p), address: addressOf(p, channel) }))
	);
}

/** What a number or `@username` typed in the search finds, on a network that takes it. */
export function typedAddress(channel: Channel, text: string): Address | undefined {
	const rule = NEW_CHAT[channel];
	const typed = text.trim();
	if (!rule) return undefined;
	if (/^@[\w.]{3,64}$/.test(typed)) return rule.username ? { username: typed.slice(1) } : undefined;
	if (/^\+?[\d\s().-]{7,}$/.test(typed)) {
		const phone = e164(typed);
		return phone ? { phone } : undefined;
	}
}

/** How a person not in the contacts is found: a full number, else a username where one works. */
export function strangerAddress(channel: Channel, who: Stranger): Address | undefined {
	const rule = NEW_CHAT[channel];
	if (!rule) return undefined;
	const phone = who.phone ? e164(who.phone) : '';
	if (phone) return { phone };
	const username = who.username?.trim().replace(/^@/, '');
	return rule.username && username ? { username } : undefined;
}

/** Every number a contact has, as E.164. */
const numbersOf = (who: Person) =>
	[who.mainNumber, ...who.phones.flatMap((n) => [n.e164, n.value])]
		.map((n) => (n ? e164(n) : ''))
		.filter(Boolean);

/** The saved contact a number or username belongs to, archived or marked ones included. */
export function ownerOf(people: Person[], address: Address, channel: Channel): Person | undefined {
	const username = address.username?.toLowerCase();
	return people.find((p) =>
		address.phone
			? numbersOf(p).includes(address.phone)
			: p.identities.some(
					(i) => i.channel === channel && i.handle.replace(/^@/, '').toLowerCase() === username
				)
	);
}

/**
 * At most `max` of these, taking one from each key in turn so a slow or crowded network does not
 * push the others out. Their order stays the same.
 */
export function fairShare<T>(items: T[], key: (item: T) => string, max: number): T[] {
	const seen = new Map<string, number>();
	const ranked = items.map((item, at) => {
		const name = key(item);
		const rank = (seen.get(name) ?? 0) + 1;
		seen.set(name, rank);
		return { item, at, rank };
	});
	return ranked
		.sort((a, b) => a.rank - b.rank || a.at - b.at)
		.slice(0, max)
		.sort((a, b) => a.at - b.at)
		.map((r) => r.item);
}

/** Why this name will not do for a group here. */
export function badTitle(channel: Channel, title: string): string | undefined {
	const rule = NEW_CHAT[channel];
	if (!rule || rule.title === 'none') return undefined;
	if (rule.title === 'required' && !title.trim()) return 'Give the group a name.';
	if (rule.titleMax && title.trim().length > rule.titleMax) {
		return `A group name on ${channel} can be ${rule.titleMax} characters.`;
	}
}

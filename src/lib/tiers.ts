/**
 * Relationship tiers. The owner edits them in Settings → Contacts; a person stores the tier's name.
 * The list runs from closest to furthest. Pure: the browser and the server use the same rules.
 */
import { z } from 'zod';

export const TIER_COLORS = [
	'rose',
	'amber',
	'emerald',
	'teal',
	'sky',
	'blue',
	'violet',
	'slate'
] as const;
export type TierColor = (typeof TIER_COLORS)[number];

export const tierSchema = z.object({
	name: z
		.string()
		.trim()
		.min(1, 'Every tier needs a name')
		.max(40)
		.regex(/^[\p{L}\p{N} _&/+-]+$/u, 'Use letters, numbers and spaces in a tier name'),
	/** Read by you, and by any agent asked to sort people into tiers. */
	description: z.string().trim().max(500),
	color: z.enum(TIER_COLORS),
	/** Hides the "Never needs a reply" button in a chat. Stored as `close` so saved tiers still load. */
	close: z.boolean()
});
export type TierDef = z.infer<typeof tierSchema>;

export const tierSettingsSchema = z
	.object({
		tiers: z.array(tierSchema).min(1, 'Keep at least one tier').max(20),
		/** Where imported contacts land until you sort them. */
		imported: z.string(),
		/** The tier of a contact you add yourself. */
		added: z.string()
	})
	.superRefine((s, ctx) => {
		const names = s.tiers.map((t) => t.name.toLowerCase());
		if (new Set(names).size !== names.length)
			ctx.addIssue({ code: 'custom', message: 'Two tiers have the same name' });
		for (const key of ['imported', 'added'] as const) {
			if (!s.tiers.some((t) => t.name === s[key]))
				ctx.addIssue({ code: 'custom', message: 'Pick a tier for new contacts' });
		}
	});
export type TierSettings = z.infer<typeof tierSettingsSchema>;

const tier = (name: string, color: TierColor, description: string, close = false): TierDef => ({
	name,
	color,
	description,
	close
});

export const DEFAULT_TIERS: TierSettings = {
	tiers: [
		tier('Inner circle', 'rose', 'Partner, closest family and friends.', true),
		tier('Close', 'blue', 'Good friends and family you make plans with.', true),
		tier('Friend', 'emerald', 'Friends you like to keep up with.', true),
		tier('Professional', 'sky', 'Work, clients and career contacts worth keeping warm.', true),
		tier('Acquaintance', 'slate', 'People you know a little. An occasional hello.'),
		tier('Dormant', 'slate', 'No active relationship: old, one-off or not yet sorted.')
	],
	imported: 'Dormant',
	added: 'Friend'
};

export const findTier = (settings: TierSettings, name: string | undefined) =>
	settings.tiers.find((t) => t.name === name);

/** 0 is closest. An unknown name sorts last. */
export function tierRank(settings: TierSettings, name: string): number {
	const at = settings.tiers.findIndex((t) => t.name === name);
	return at < 0 ? settings.tiers.length : at;
}

export const tierNames = (settings: TierSettings) => settings.tiers.map((t) => t.name);

/** One line per tier, for an agent's prompt. */
export const describeTiers = (settings: TierSettings) =>
	settings.tiers.map((t) => `- ${t.name}: ${t.description || 'No description.'}`).join('\n');

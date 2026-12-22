/**
 * The sections of Settings, in order. Each stream adds its own line here and its own folder
 * under `routes/settings/`: channels (CHANNELS), agents and security (AUTH).
 */
export const SETTINGS_SECTIONS = [
	{ href: '/settings/channels', label: 'Channels' },
	{ href: '/settings/contacts', label: 'Contacts' },
	{ href: '/settings/notifications', label: 'Notifications' },
	{ href: '/settings/rules', label: 'Rules' },
	{ href: '/settings/agents', label: 'Agents' },
	{ href: '/settings/general', label: 'General' },
	{ href: '/settings/security', label: 'Security' },
	{ href: '/settings/setup', label: 'Setup' }
] as const satisfies readonly {
	href: `/settings/${string}`;
	label: string;
	sampleOnly?: boolean;
}[];

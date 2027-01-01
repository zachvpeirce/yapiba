/**
 * The before and after of a proposed local agent or settings change, for the proposal card.
 * Every field the change names gets a line, so nothing is applied that was not shown.
 */
export type ChangeRow = { label: string; before?: string; after: string };

type Agent = Record<string, unknown> & { id: string; contextConfig?: object };
type Tier = { name: string; description: string; color: string; close: boolean };
type Tiers = { tiers: Tier[]; imported: string; added: string };
export type CurrentSettings = {
	general: Record<string, unknown>;
	tiers: Tiers;
	notifications: { deviceId: string; name: string; prefs: Record<string, unknown> }[];
};
export type ProposedAgent = { agentId?: string; set: Record<string, unknown> };
export type ProposedSettings = {
	general?: Record<string, unknown>;
	tiers?: Tiers & { moves?: Record<string, string> };
	notifications?: { deviceId: string; prefs: Record<string, unknown> }[];
};

const LABELS: Record<string, string> = {
	systemPrompt: 'System prompt',
	userPromptTemplate: 'Prompt template',
	outputMode: 'Output mode',
	outputSchema: 'Output fields',
	decisionQuestions: 'Decision questions',
	maxTokens: 'Max tokens',
	notesLimit: 'Notes limit',
	messagesLimit: 'Messages limit',
	endpointId: 'Endpoint',
	scopes: 'May read',
	timeZone: 'Time zone',
	phoneCountry: 'Phone country',
	calmCounts: 'Calm counts',
	startScreen: 'Start screen',
	scheduleJitter: 'Off-minute scheduling',
	scope: 'Alert on',
	includeUnlinked: 'Include unlinked senders',
	quietHours: 'Quiet hours',
	quietStart: 'Quiet from',
	quietEnd: 'Quiet until',
	showPreview: 'Show message preview',
	unsentMessages: 'Unsent scheduled messages',
	dueTasks: 'Tasks due',
	snoozes: 'Snoozes ending',
	birthdays: 'Birthdays'
};
const label = (key: string) => LABELS[key] ?? key[0].toUpperCase() + key.slice(1);

export function valueText(value: unknown): string {
	if (value === undefined || value === null || value === '') return '(none)';
	if (typeof value === 'boolean') return value ? 'On' : 'Off';
	if (Array.isArray(value) && value.every((v) => typeof v === 'string'))
		return value.join(', ') || '(none)';
	return typeof value === 'object' ? JSON.stringify(value, null, 2) : String(value);
}

export function agentRows(
	change: ProposedAgent,
	agents: Agent[],
	endpoints: { id: string; name: string }[]
): ChangeRow[] | undefined {
	const found = change.agentId ? agents.find((a) => a.id === change.agentId) : undefined;
	// The agent it would change has gone.
	if (change.agentId && !found) return undefined;
	const was: Record<string, unknown> | undefined = found && { ...found, ...found.contextConfig };
	return Object.entries(change.set).map(([key, value]) => ({
		label: label(key),
		...(was && { before: valueText(was[key]) }),
		after: valueText(
			key === 'endpointId' ? (endpoints.find((e) => e.id === value)?.name ?? value) : value
		)
	}));
}

const tierLines = ({ tiers, imported, added }: Tiers) =>
	[
		...tiers.map(
			(t) =>
				`${t.name} (${t.color}${t.close ? ', close' : ''})${t.description ? `: ${t.description}` : ''}`
		),
		`Imported contacts: ${imported}`,
		`Contacts you add: ${added}`
	].join('\n');

export function settingsRows(
	change: ProposedSettings,
	now: CurrentSettings
): ChangeRow[] | undefined {
	const rows: ChangeRow[] = [];
	for (const [key, value] of Object.entries(change.general ?? {}))
		rows.push({ label: label(key), before: valueText(now.general[key]), after: valueText(value) });
	if (change.tiers) {
		rows.push({ label: 'Tiers', before: tierLines(now.tiers), after: tierLines(change.tiers) });
		const moves = Object.entries(change.tiers.moves ?? {});
		if (moves.length)
			rows.push({
				label: 'People move (no Undo)',
				after: moves.map(([from, to]) => `${from} → ${to}`).join('\n')
			});
	}
	for (const { deviceId, prefs } of change.notifications ?? []) {
		const device = now.notifications.find((d) => d.deviceId === deviceId);
		if (!device) return undefined;
		for (const [key, value] of Object.entries(prefs))
			rows.push({
				label: `${device.name || 'Device'}: ${label(key)}`,
				before: valueText(device.prefs[key]),
				after: valueText(value)
			});
	}
	return rows;
}

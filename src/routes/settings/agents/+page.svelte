<script lang="ts">
	import ContactPicker from '#lib/ContactPicker.svelte';
	import { onMount } from 'svelte';
	import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
	import CopyButton from '#lib/CopyButton.svelte';
	import { displayName } from '#lib/contact.ts';
	import { timeZone } from '#lib/general.ts';
	import SectionCard from '#lib/SectionCard.svelte';
	import Switch from '#lib/Switch.svelte';
	import { data } from '#lib/store.svelte.ts';

	type Token = {
		id: string;
		prefix: string;
		expiresAt: string | null;
		lastUsedAt: string | null;
		revokedAt: string | null;
	};
	type McpAgent = { id: string; name: string; enabled: boolean; scopes: string[]; tokens: Token[] };
	type Connection = {
		id: string;
		agentId: string;
		client: string;
		createdAt: string;
		lastUsedAt: string | null;
	};
	type Event = {
		id: string;
		at: string;
		who: string;
		action: string;
		result: string;
		detail: { name?: string; changed?: string } | null;
	};

	type Provider = {
		id: string;
		name: string;
		kind: 'openai-chat' | 'systemone-decision';
		baseUrl: string;
		hasKey: boolean;
		keyHint: string | null;
		defaultModel: string;
		allowExternalPrivateData: boolean;
		enabled: boolean;
		network: 'home' | 'external';
	};

	type OutputField = {
		name: string;
		type: 'string' | 'number' | 'boolean' | 'enum';
		description?: string;
		required?: boolean;
	};

	type DecisionQuestionDef =
		| { type: 'noul'; instructions: string }
		| { type: 'choice'; instructions: string; criteria: Record<string, string> };

	type EditableDecisionQuestion = {
		key: string;
		type: 'noul' | 'choice';
		instructions: string;
		options: { key: string; description: string }[];
	};

	const DECISION_TEMPLATES: Record<string, EditableDecisionQuestion[]> = {
		reply_triage: [
			{
				key: 'needs_reply',
				type: 'noul',
				instructions:
					'Is a reply from the user owed on the new messages? Yes when the sender is waiting for an answer, plan, or reaction. No for bare sign-offs or automated notices.',
				options: []
			},
			{
				key: 'how_soon',
				type: 'choice',
				instructions: 'If the user replies, how soon would the sender expect an answer?',
				options: [
					{ key: 'now', description: 'Within hours: time-sensitive, waiting now, or urgent.' },
					{ key: 'day', description: 'Same day or next: normal question or near-term plan.' },
					{ key: 'week', description: 'No rush: casual sharing or distant plan.' }
				]
			}
		],
		message_kind: [
			{
				key: 'kind',
				type: 'choice',
				instructions: 'What are the newest messages from the sender primarily doing?',
				options: [
					{ key: 'asks', description: 'Asks a question, makes a request, or invites to a plan.' },
					{ key: 'shares', description: 'Shares news, feelings, or a photo a friend replies to.' },
					{ key: 'closes', description: 'Only acknowledges or signs off (thanks, ok, haha).' },
					{ key: 'notice', description: 'Automated notice, code, receipt, or advert.' }
				]
			}
		],
		person_vs_business: [
			{
				key: 'is_human',
				type: 'noul',
				instructions:
					'Is this sender a real individual personally writing to the user (yes), or a business, bot, or mass broadcast (no)?',
				options: []
			}
		]
	};

	type LocalAgent = {
		id: string;
		slug: string;
		name: string;
		description: string;
		kind: 'prompt' | 'decision';
		enabled: boolean;
		providerId: string;
		model: string | null;
		scopes: string[];
		contextConfig: {
			includeProfile: boolean;
			includeNotes: boolean;
			notesLimit: number;
			includeMessages: boolean;
			messagesLimit: number;
			includeTasks: boolean;
			includeHistoryStats: boolean;
		};
		systemPrompt: string;
		userPromptTemplate: string;
		outputMode: 'text' | 'json';
		outputSchema: OutputField[] | null;
		decisionPreset: string | null;
		decisionQuestions: Record<string, DecisionQuestionDef> | null;
		temperature: number | null;
		maxTokens: number | null;
		promptHistory: { systemPrompt: string; userPromptTemplate: string; by: string; at: string }[];
	};

	const WORDS: Record<string, { group: string; label: string; badge?: 'write' | 'send' }> = {
		'people:read': { group: 'People', label: 'See names, tier, channels, birthdays' },
		'people:notes': { group: 'People', label: 'Read notes and “about”' },
		'people:propose': { group: 'People', label: 'Propose contact changes (you approve)' },
		'people:write': {
			group: 'People',
			label: 'Create, update, add notes to, and archive contacts directly',
			badge: 'write'
		},
		'tasks:read': { group: 'Tasks', label: 'See tasks' },
		'tasks:propose': { group: 'Tasks', label: 'Propose tasks (you approve)' },
		'tasks:write': {
			group: 'Tasks',
			label: 'Full task CRUD: create, update, snooze, and archive/delete tasks',
			badge: 'write'
		},
		'messages:meta': { group: 'Messages', label: 'See who wrote and when (no text)' },
		'messages:read': { group: 'Messages', label: 'Read message text' },
		'messages:write': {
			group: 'Messages',
			label: 'Save reply drafts and update unread/needs-reply state',
			badge: 'write'
		},
		'messages:send': {
			group: 'Messages',
			label: 'Send, schedule, cancel, and react to messages directly',
			badge: 'send'
		},
		'channels:read': { group: 'Channels', label: 'See which channels are on' },
		'rules:read': { group: 'Rules', label: 'Inspect and dry-run YAML rules' },
		'rules:propose': { group: 'Rules', label: 'Propose YAML rules (you approve)' },
		'rules:write': {
			group: 'Rules',
			label: 'Create, update, toggle, and delete YAML rules directly',
			badge: 'write'
		},
		'agents:read': { group: 'Local agents', label: 'See local agents and their prompts' },
		'agents:propose': {
			group: 'Local agents',
			label:
				'Propose new or changed local agents (you approve). With message text, a message could try to steer what is proposed: read it before you Apply'
		},
		'agents:write': {
			group: 'Local agents',
			label:
				'Create and change local agents and their prompts directly. With “Read message text”, text in a message could try to rewrite your prompts. If a rule sends what a local agent writes, this changes what is sent, even without “Send”',
			badge: 'write'
		},
		'settings:read': {
			group: 'Settings',
			label: 'See tiers, notification and general preferences'
		},
		'settings:propose': { group: 'Settings', label: 'Propose settings changes (you approve)' },
		'settings:write': {
			group: 'Settings',
			label:
				'Change tiers, notification and general preferences directly. A tier change can move people, and with them which rules apply',
			badge: 'write'
		}
	};

	/** Text anyone can send, beside a scope that rewrites instructions. */
	const steerable = (held: string[]) =>
		held.includes('agents:write') && held.includes('messages:read');
	const STEER_WARNING =
		'This agent reads message text and may change local agents. Text in a message could try to influence a prompt change without you seeing it. Consider “Propose” instead.';

	function pickScopePreset(kind: 'readonly' | 'propose' | 'full') {
		if (kind === 'readonly') {
			picked = ['people:read', 'tasks:read', 'messages:meta', 'channels:read', 'rules:read'];
		} else if (kind === 'propose') {
			picked = [
				'people:read',
				'people:notes',
				'people:propose',
				'tasks:read',
				'tasks:propose',
				'messages:meta',
				'messages:read',
				'channels:read',
				'rules:read',
				'rules:propose'
			];
		} else {
			// Local agents and settings are only ever ticked by hand.
			picked = scopes.filter((s) => !/^(agents|settings):/.test(s));
		}
	}

	let tab = $state<'local' | 'endpoints' | 'mcp'>('local');
	let problem = $state('');

	// ---- Providers state
	let providers = $state<Provider[]>([]);
	let addingProvider = $state(false);
	let editProviderId = $state<string | null>(null);
	let pName = $state('');
	let pKind = $state<'openai-chat' | 'systemone-decision'>('openai-chat');
	let pUrl = $state('');
	let pKey = $state('');
	let pModel = $state('');
	let pAllowExternal = $state(false);
	let testingProvider = $state<Record<string, boolean>>({});
	let providerProbe = $state<
		Record<string, { ok: boolean; latencyMs: number; models: string[]; error?: string }>
	>({});

	// ---- Local agents state
	let localAgents = $state<LocalAgent[]>([]);
	let localScopes = $state<string[]>([]);
	let addingLocal = $state(false);
	let editLocalId = $state<string | null>(null);
	let laName = $state('');
	let laSlug = $state('');
	let laDesc = $state('');
	let laKind = $state<'prompt' | 'decision'>('prompt');
	let laProviderId = $state('');
	let laModel = $state('');
	let laScopes = $state<string[]>(['people:read', 'messages:meta', 'tasks:read']);
	let laIncludeProfile = $state(true);
	let laIncludeNotes = $state(false);
	let laIncludeMessages = $state(true);
	let laMessagesLimit = $state(12);
	let laIncludeTasks = $state(true);
	let laIncludeHistory = $state(true);
	let laSystemPrompt = $state(
		'You help the owner keep up with personal messages. Be concise, warm, and natural.'
	);
	let laUserTemplate = $state(
		'Contact: {{person.name}} ({{person.tier}})\n\nRecent messages:\n{{augmented.messages}}\n\nDraft a concise reply.'
	);
	let laOutputMode = $state<'text' | 'json'>('json');
	let laOutputFieldsText = $state('text:string:Suggested reply text\nwhy:string:Short reason');
	let laDecisionQuestions = $state<EditableDecisionQuestion[]>(
		structuredClone(DECISION_TEMPLATES.reply_triage)
	);
	let laDecisionYamlMode = $state(false);
	let laDecisionYaml = $state('');
	let laDecisionYamlError = $state('');
	let laTemp = $state('0.3');

	// Local agent test sandbox
	let testingLocalId = $state<string | null>(null);
	let testPersonId = $state('');
	let testLocalBusy = $state(false);
	let testLocalOutput = $state<string>('');

	// ---- External MCP agents state
	let agents = $state<McpAgent[]>([]);
	let scopes = $state<string[]>([]);
	let events = $state<Event[]>([]);
	let name = $state('');
	let picked = $state<string[]>(['people:read', 'tasks:read', 'messages:meta']);
	let fresh = $state<{ agent: string; token: string } | null>(null);
	let removing = $state('');
	let adding = $state(false);
	let expandedScopes = $state<Record<string, boolean>>({});
	let showRevoked = $state<Record<string, boolean>>({});
	let connections = $state<Connection[]>([]);
	let logOpen = $state(true);

	const groupedScopes = $derived.by(() => {
		const groups = new Map<string, string[]>();
		for (const scope of scopes) {
			const g = WORDS[scope]?.group ?? 'Other';
			const list = groups.get(g) ?? [];
			list.push(scope);
			groups.set(g, list);
		}
		return [...groups.entries()];
	});

	const activePeople = $derived(
		data.people
			.filter((p) => !p.archivedAt)
			.sort((a, b) => displayName(a).localeCompare(displayName(b)))
	);

	async function call(path: string, method = 'GET', body?: object) {
		problem = '';
		const response = await fetch(path, {
			method,
			headers: body ? { 'content-type': 'application/json' } : undefined,
			body: body ? JSON.stringify(body) : undefined
		});
		if (!response.ok) {
			const err = (await response.json().catch(() => null)) as { message?: string } | null;
			problem = err?.message || 'That did not work. Nothing was changed.';
			return null;
		}
		return response.json();
	}

	async function load() {
		const [mcp, log, prov, loc] = await Promise.all([
			call('/api/agents'),
			call('/api/audit'),
			call('/api/providers'),
			call('/api/local-agents')
		]);
		if (mcp) ({ agents, scopes } = mcp);
		if (mcp) connections = mcp.connections ?? [];
		if (log) events = log.events;
		if (prov) {
			providers = prov.providers;
			if (!laProviderId && providers.length) laProviderId = providers[0].id;
		}
		if (loc) {
			localAgents = loc.localAgents;
			localScopes = loc.scopes;
		}
		if (!testPersonId && activePeople.length) testPersonId = activePeople[0].id;
	}
	onMount(load);

	// ---- Provider helpers
	function startAddProvider() {
		addingProvider = true;
		editProviderId = null;
		pKey = '';
		pName = 'OpenAI';
		pKind = 'openai-chat';
		pUrl = 'https://api.openai.com/v1';
		pModel = 'gpt-4.1-mini';
		pAllowExternal = false;
	}

	function startEditProvider(p: Provider) {
		editProviderId = p.id;
		addingProvider = true;
		pName = p.name;
		pKind = p.kind;
		pUrl = p.baseUrl;
		pKey = '';
		pModel = p.defaultModel;
		pAllowExternal = p.allowExternalPrivateData;
	}

	async function saveProvider(event: SubmitEvent) {
		event.preventDefault();
		const payload = {
			name: pName,
			kind: pKind,
			baseUrl: pUrl,
			defaultModel: pModel,
			allowExternalPrivateData: pAllowExternal,
			...(pKey.trim() && { apiKey: pKey.trim() })
		};
		const ok = editProviderId
			? await call(`/api/providers/${editProviderId}`, 'PATCH', payload)
			: await call('/api/providers', 'POST', payload);
		if (ok) {
			addingProvider = false;
			editProviderId = null;
			pKey = '';
			await load();
		}
	}

	async function probeProvider(p: Provider) {
		testingProvider = { ...testingProvider, [p.id]: true };
		const res = await call(`/api/providers/${p.id}/test`, 'POST');
		testingProvider = { ...testingProvider, [p.id]: false };
		if (res) providerProbe = { ...providerProbe, [p.id]: res };
	}

	// ---- Local agent helpers
	function parseOutputFields(raw: string): OutputField[] {
		return raw
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean)
			.map((line) => {
				const [fname, ftype, ...desc] = line.split(':');
				const type: OutputField['type'] =
					ftype === 'number' || ftype === 'boolean' || ftype === 'enum' ? ftype : 'string';
				return {
					name: fname.trim(),
					type,
					description: desc.join(':').trim() || undefined,
					required: true
				};
			})
			.filter((f) => f.name.length > 0);
	}

	function formatOutputFields(fields: OutputField[] | null): string {
		if (!fields?.length) return '';
		return fields
			.map((f) => `${f.name}:${f.type}${f.description ? `:${f.description}` : ''}`)
			.join('\n');
	}

	function questionsToRecord(
		list: EditableDecisionQuestion[]
	): Record<string, DecisionQuestionDef> {
		const out: Record<string, DecisionQuestionDef> = {};
		for (const q of list) {
			const key = q.key.trim().replace(/[^a-zA-Z0-9_]/g, '_');
			const instructions = q.instructions.trim();
			if (!key || !instructions) continue;
			if (q.type === 'noul') {
				out[key] = { type: 'noul', instructions };
			} else {
				const criteria: Record<string, string> = {};
				for (const opt of q.options) {
					const ok = opt.key.trim().replace(/[^a-zA-Z0-9_]/g, '_');
					const desc = opt.description.trim();
					if (ok && desc) criteria[ok] = desc;
				}
				if (Object.keys(criteria).length) {
					out[key] = { type: 'choice', instructions, criteria };
				}
			}
		}
		return out;
	}

	function recordToQuestions(
		rec: Record<string, DecisionQuestionDef> | null
	): EditableDecisionQuestion[] {
		if (!rec) return [];
		return Object.entries(rec).map(([key, def]) => ({
			key,
			type: def.type,
			instructions: def.instructions,
			options:
				def.type === 'choice'
					? Object.entries(def.criteria).map(([k, description]) => ({ key: k, description }))
					: []
		}));
	}

	function loadDecisionTemplate(templateKey: string) {
		const tpl = DECISION_TEMPLATES[templateKey];
		if (!tpl) return;
		laDecisionQuestions = structuredClone(tpl);
		if (laDecisionYamlMode) {
			laDecisionYaml = stringifyYaml(questionsToRecord(laDecisionQuestions), { indent: 2 });
			laDecisionYamlError = '';
		}
	}

	function toggleDecisionYamlMode() {
		laDecisionYamlError = '';
		if (!laDecisionYamlMode) {
			laDecisionYaml = stringifyYaml(questionsToRecord(laDecisionQuestions), { indent: 2 });
			laDecisionYamlMode = true;
			return;
		}
		try {
			const parsed = parseYaml(laDecisionYaml) as Record<string, DecisionQuestionDef> | null;
			if (!parsed || typeof parsed !== 'object') {
				laDecisionYamlError = 'YAML must be a map of question keys to question definitions.';
				return;
			}
			laDecisionQuestions = recordToQuestions(parsed);
			laDecisionYamlMode = false;
		} catch (err) {
			laDecisionYamlError = err instanceof Error ? err.message.split('\n')[0] : 'Invalid YAML';
		}
	}

	function addDecisionQuestion() {
		laDecisionQuestions = [
			...laDecisionQuestions,
			{
				key: `question_${laDecisionQuestions.length + 1}`,
				type: 'noul',
				instructions: '',
				options: []
			}
		];
	}

	function removeDecisionQuestion(idx: number) {
		laDecisionQuestions = laDecisionQuestions.filter((_, i) => i !== idx);
	}

	function addChoiceOption(qIdx: number) {
		const q = laDecisionQuestions[qIdx];
		if (!q) return;
		q.options = [...q.options, { key: `option_${q.options.length + 1}`, description: '' }];
	}

	function removeChoiceOption(qIdx: number, optIdx: number) {
		const q = laDecisionQuestions[qIdx];
		if (!q) return;
		q.options = q.options.filter((_, i) => i !== optIdx);
	}

	const celHintPaths = $derived.by(() => {
		const rec = questionsToRecord(laDecisionQuestions);
		const hints: string[] = [];
		for (const [key, def] of Object.entries(rec)) {
			if (def.type === 'noul') hints.push(`steps.decide.${key} >= 0.7`);
			else {
				const first = Object.keys(def.criteria)[0];
				if (first) hints.push(`steps.decide.${key}.${first} >= 0.5`);
			}
		}
		return hints;
	});

	function startNewLocalAgent() {
		editLocalId = null;
		addingLocal = !addingLocal;
		if (!addingLocal) return;
		laName = '';
		laSlug = '';
		laDesc = '';
		laKind = 'prompt';
		laProviderId = providers[0]?.id ?? '';
		laModel = '';
		laScopes = ['people:read', 'messages:meta', 'tasks:read'];
		laIncludeProfile = true;
		laIncludeNotes = false;
		laIncludeMessages = true;
		laMessagesLimit = 12;
		laIncludeTasks = true;
		laIncludeHistory = true;
		laSystemPrompt =
			'You help the owner keep up with personal messages. Be concise, warm, and natural.';
		laUserTemplate =
			'Contact: {{person.name}} ({{person.tier}})\n\nRecent messages:\n{{augmented.messages}}\n\nDraft a concise reply.';
		laOutputMode = 'json';
		laOutputFieldsText = 'text:string:Suggested reply text\nwhy:string:Short reason';
		laDecisionQuestions = structuredClone(DECISION_TEMPLATES.reply_triage);
		laDecisionYamlMode = false;
		laDecisionYaml = '';
		laDecisionYamlError = '';
		laTemp = '0.3';
	}

	/** The prompt being replaced is kept too, so restoring can itself be undone. */
	async function restorePrompt(agent: LocalAgent, version: LocalAgent['promptHistory'][number]) {
		const { systemPrompt, userPromptTemplate } = version;
		const done = await call(`/api/local-agents/${agent.id}`, 'PATCH', {
			systemPrompt,
			userPromptTemplate
		});
		if (done) await load();
	}

	function startEditLocalAgent(a: LocalAgent) {
		editLocalId = a.id;
		addingLocal = true;
		laName = a.name;
		laSlug = a.slug;
		laDesc = a.description;
		laKind = a.kind;
		laProviderId = a.providerId;
		laModel = a.model ?? '';
		laScopes = [...a.scopes];
		laIncludeProfile = a.contextConfig.includeProfile;
		laIncludeNotes = a.contextConfig.includeNotes;
		laIncludeMessages = a.contextConfig.includeMessages;
		laMessagesLimit = a.contextConfig.messagesLimit;
		laIncludeTasks = a.contextConfig.includeTasks;
		laIncludeHistory = a.contextConfig.includeHistoryStats;
		laSystemPrompt = a.systemPrompt;
		laUserTemplate = a.userPromptTemplate;
		laOutputMode = a.outputMode;
		laOutputFieldsText = formatOutputFields(a.outputSchema);
		laDecisionQuestions =
			a.decisionQuestions && Object.keys(a.decisionQuestions).length
				? recordToQuestions(a.decisionQuestions)
				: structuredClone(
						DECISION_TEMPLATES[a.decisionPreset ?? 'reply_triage'] ??
							DECISION_TEMPLATES.reply_triage
					);
		laDecisionYamlMode = false;
		laDecisionYaml = '';
		laDecisionYamlError = '';
		laTemp = a.temperature !== null ? String(a.temperature) : '0.3';
	}

	async function saveLocalAgent(event: SubmitEvent) {
		event.preventDefault();
		let decisionQuestions: Record<string, DecisionQuestionDef> | null = null;
		if (laKind === 'decision') {
			if (laDecisionYamlMode) {
				try {
					const parsed = parseYaml(laDecisionYaml) as Record<string, DecisionQuestionDef> | null;
					if (!parsed || typeof parsed !== 'object' || !Object.keys(parsed).length) {
						laDecisionYamlError = 'Define at least one decision question.';
						return;
					}
					decisionQuestions = parsed;
				} catch (err) {
					laDecisionYamlError = err instanceof Error ? err.message.split('\n')[0] : 'Invalid YAML';
					return;
				}
			} else {
				decisionQuestions = questionsToRecord(laDecisionQuestions);
				if (!Object.keys(decisionQuestions).length) {
					problem = 'Add at least one decision question with a key and instructions.';
					return;
				}
			}
		}

		const payload = {
			name: laName,
			slug: laSlug || undefined,
			description: laDesc,
			kind: laKind,
			providerId: laProviderId,
			model: laModel.trim() || null,
			scopes: laScopes,
			contextConfig: {
				includeProfile: laIncludeProfile,
				includeNotes: laIncludeNotes,
				includeMessages: laIncludeMessages,
				messagesLimit: Number(laMessagesLimit) || 12,
				includeTasks: laIncludeTasks,
				includeHistoryStats: laIncludeHistory
			},
			systemPrompt: laKind === 'prompt' ? laSystemPrompt : '',
			userPromptTemplate: laUserTemplate,
			outputMode: laOutputMode,
			outputSchema:
				laKind === 'prompt' && laOutputMode === 'json'
					? parseOutputFields(laOutputFieldsText)
					: null,
			decisionPreset: null,
			decisionQuestions,
			temperature: laKind === 'prompt' && laTemp !== '' ? Number(laTemp) : null
		};
		const ok = editLocalId
			? await call(`/api/local-agents/${editLocalId}`, 'PATCH', payload)
			: await call('/api/local-agents', 'POST', payload);
		if (ok) {
			addingLocal = false;
			editLocalId = null;
			await load();
		}
	}

	async function runLocalTest(agentId: string, previewOnly: boolean) {
		testLocalBusy = true;
		testLocalOutput = '';
		const res = await call(`/api/local-agents/${agentId}/test`, 'POST', {
			personId: testPersonId || undefined,
			previewOnly
		});
		testLocalBusy = false;
		if (res) {
			testLocalOutput = JSON.stringify(previewOnly ? res.preview : res.result, null, 2);
		}
	}

	// ---- MCP agent helpers
	async function addMcp(event: SubmitEvent) {
		event.preventDefault();
		if (await call('/api/agents', 'POST', { name, scopes: picked })) {
			name = '';
			adding = false;
			await load();
		}
	}
	async function changeMcp(agent: McpAgent, patch: { enabled?: boolean; scopes?: string[] }) {
		if (await call(`/api/agents/${agent.id}`, 'PATCH', patch)) await load();
	}
	function toggleMcpScope(agent: McpAgent, scope: string) {
		const next = agent.scopes.includes(scope)
			? agent.scopes.filter((s) => s !== scope)
			: [...agent.scopes, scope];
		return changeMcp(agent, { scopes: next });
	}
	async function issue(agent: McpAgent, days: number | null) {
		const made = await call(`/api/agents/${agent.id}/tokens`, 'POST', { days });
		if (made) {
			fresh = { agent: agent.name, token: made.token };
			await load();
		}
	}
	async function endConnection(agent: McpAgent, grant: Connection) {
		if (await call(`/api/agents/${agent.id}/connections/${grant.id}`, 'DELETE')) await load();
	}

	async function revoke(agent: McpAgent, token: Token) {
		if (await call(`/api/agents/${agent.id}/tokens/${token.id}`, 'DELETE')) await load();
	}
	async function removeMcp(agent: McpAgent) {
		if (removing !== agent.id) {
			removing = agent.id;
			return;
		}
		removing = '';
		if (await call(`/api/agents/${agent.id}`, 'DELETE')) await load();
	}

	const providerById = (id: string) => providers.find((p) => p.id === id);

	const when = (iso: string | null) =>
		iso
			? new Date(iso).toLocaleString('en-US', {
					timeZone: timeZone(),
					dateStyle: 'medium',
					timeStyle: 'short'
				})
			: '';
</script>

<section class="max-w-3xl space-y-4">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h2 class="text-lg font-extrabold tracking-tight">Agents</h2>
			<p class="mt-1 text-xs leading-relaxed muted">
				Local agents and model endpoints for automations, and what an MCP agent may read, propose or
				change.
			</p>
		</div>
	</div>

	<!-- Clean 3-tab selector -->
	<div class="flex flex-wrap gap-1.5 border-b border-hairline pb-2.5" role="tablist">
		<button
			type="button"
			role="tab"
			aria-selected={tab === 'local'}
			class="toggle !min-h-8 text-xs"
			onclick={() => (tab = 'local')}
		>
			Local agents
			{#if localAgents.length}
				<span class="ml-1 opacity-75">({localAgents.length})</span>
			{/if}
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={tab === 'endpoints'}
			class="toggle !min-h-8 text-xs"
			onclick={() => (tab = 'endpoints')}
		>
			Model endpoints
			{#if providers.length}
				<span class="ml-1 opacity-75">({providers.length})</span>
			{/if}
		</button>
		<button
			type="button"
			role="tab"
			aria-selected={tab === 'mcp'}
			class="toggle !min-h-8 text-xs"
			onclick={() => (tab = 'mcp')}
		>
			MCP access
			{#if agents.length}
				<span class="ml-1 opacity-75">({agents.length})</span>
			{/if}
		</button>
	</div>

	{#if problem}
		<p
			class="rounded-lg bg-rose-500/10 px-3 py-2 text-xs font-semibold text-rose-700 ring-1 ring-rose-500/20 dark:text-rose-300"
			role="alert"
		>
			{problem}
		</p>
	{/if}

	<!-- TAB 1: LOCAL AGENTS -->
	{#if tab === 'local'}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="text-xs muted">
				Pre-defined prompts or decision models triggered by YAML rules with scoped contact/chat
				data.
			</p>
			{#if providers.length}
				<button
					type="button"
					class={addingLocal ? 'btn' : 'btn-primary'}
					onclick={startNewLocalAgent}
				>
					{addingLocal ? 'Close' : '+ Add local agent'}
				</button>
			{/if}
		</div>

		{#if !providers.length}
			<SectionCard
				title="Add a model endpoint first"
				subtitle="Point Yapiba at an OpenAI-compatible server, on this machine or elsewhere"
			>
				<button type="button" class="btn-primary" onclick={() => (tab = 'endpoints')}>
					Go to Model endpoints
				</button>
			</SectionCard>
		{/if}

		{#if addingLocal}
			<SectionCard title={editLocalId ? 'Edit local agent' : 'New local agent'}>
				<form class="space-y-3" onsubmit={saveLocalAgent}>
					<div class="grid gap-3 sm:grid-cols-2">
						<label class="grid gap-1 text-xs font-semibold">
							Name
							<input
								class="w-full field"
								placeholder="e.g. Warm Drafter or Reply Decider"
								bind:value={laName}
								maxlength="80"
								required
							/>
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							YAML slug
							<input
								class="w-full field font-mono"
								placeholder="e.g. warm-drafter"
								bind:value={laSlug}
								maxlength="80"
							/>
						</label>
					</div>

					<div class="grid gap-3 sm:grid-cols-3">
						<label class="grid gap-1 text-xs font-semibold">
							Kind
							<select
								class="w-full field"
								value={laKind}
								onchange={(e) => {
									const next = e.currentTarget.value as 'prompt' | 'decision';
									laKind = next;
									if (next === 'decision' && laUserTemplate.includes('Draft a concise reply.')) {
										laUserTemplate = '';
									} else if (next === 'prompt' && !laUserTemplate.trim()) {
										laUserTemplate =
											'Contact: {{person.name}} ({{person.tier}})\n\nRecent messages:\n{{augmented.messages}}\n\nDraft a concise reply.';
									}
								}}
							>
								<option value="prompt">Prompt (OpenAI chat)</option>
								<option value="decision">Decision (/v1/systemone)</option>
							</select>
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							Model endpoint
							<select class="w-full field" bind:value={laProviderId} required>
								{#each providers as p (p.id)}
									<option value={p.id}>{p.name} ({p.kind})</option>
								{/each}
							</select>
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							Model override
							<input
								class="w-full field font-mono"
								placeholder="Uses endpoint default"
								bind:value={laModel}
								maxlength="160"
							/>
						</label>
					</div>

					<label class="grid gap-1 text-xs font-semibold">
						Description
						<input
							class="w-full field"
							placeholder="What this agent is for"
							bind:value={laDesc}
							maxlength="400"
						/>
					</label>

					<fieldset class="space-y-1.5 card-subtle p-3">
						<legend class="px-1 eyebrow">Data access scopes (read-only)</legend>
						<div class="grid gap-1.5 sm:grid-cols-2">
							{#each localScopes as scope (scope)}
								<label class="flex cursor-pointer items-start gap-2 text-xs">
									<input type="checkbox" class="mt-0.5" value={scope} bind:group={laScopes} />
									<span>{WORDS[scope]?.label ?? scope}</span>
								</label>
							{/each}
						</div>
					</fieldset>

					<fieldset class="space-y-2 card-subtle p-3">
						<legend class="px-1 eyebrow">Augmented context</legend>
						<div class="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
							<label class="flex items-center gap-1.5">
								<input type="checkbox" bind:checked={laIncludeProfile} />
								<span>Contact profile</span>
							</label>
							<label class="flex items-center gap-1.5">
								<input type="checkbox" bind:checked={laIncludeNotes} />
								<span>Notes & about</span>
							</label>
							<label class="flex items-center gap-1.5">
								<input type="checkbox" bind:checked={laIncludeMessages} />
								<span>Recent messages</span>
							</label>
							<label class="flex items-center gap-1.5">
								<input type="checkbox" bind:checked={laIncludeTasks} />
								<span>Open tasks</span>
							</label>
							<label class="flex items-center gap-1.5">
								<input type="checkbox" bind:checked={laIncludeHistory} />
								<span>Reply history stats</span>
							</label>
						</div>
						{#if laIncludeMessages}
							<label class="flex items-center gap-2 text-xs">
								<span class="muted">Max recent messages:</span>
								<input
									type="number"
									min="1"
									max="40"
									class="w-20 field !py-1"
									bind:value={laMessagesLimit}
								/>
							</label>
						{/if}
					</fieldset>

					{#if laKind === 'prompt'}
						<label class="grid gap-1 text-xs font-semibold">
							System prompt
							<textarea rows="3" class="w-full field text-xs" bind:value={laSystemPrompt}
							></textarea>
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							User prompt template (Mustache)
							<textarea rows="5" class="w-full field font-mono text-xs" bind:value={laUserTemplate}
							></textarea>
						</label>
						<div class="grid gap-3 sm:grid-cols-2">
							<label class="grid gap-1 text-xs font-semibold">
								Output mode
								<select class="w-full field" bind:value={laOutputMode}>
									<option value="json">Structured JSON (recommended for rules)</option>
									<option value="text">Plain text</option>
								</select>
							</label>
							<label class="grid gap-1 text-xs font-semibold">
								Temperature (0–2)
								<input
									class="w-full field"
									type="number"
									step="0.1"
									min="0"
									max="2"
									bind:value={laTemp}
								/>
							</label>
						</div>
						{#if laOutputMode === 'json'}
							<label class="grid gap-1 text-xs font-semibold">
								JSON output fields (one per line: name:type:description)
								<textarea
									rows="3"
									class="w-full field font-mono text-xs"
									bind:value={laOutputFieldsText}></textarea>
							</label>
						{/if}
					{:else}
						<div class="space-y-2.5 card-subtle p-3">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div>
									<p class="eyebrow">Decision questions (/v1/systemone)</p>
									<p class="mt-0.5 text-[11px] muted">
										Define the questions this decider scores. Your YAML rules decide what actions to
										take on the probabilities.
									</p>
								</div>
								<div class="flex flex-wrap items-center gap-1">
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										onclick={() => loadDecisionTemplate('reply_triage')}
									>
										Starter: Reply
									</button>
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										onclick={() => loadDecisionTemplate('message_kind')}
									>
										Starter: Kind
									</button>
									<button
										type="button"
										class="btn-quiet !min-h-6 !px-2 text-[11px]"
										onclick={() => loadDecisionTemplate('person_vs_business')}
									>
										Starter: Human
									</button>
									<button
										type="button"
										class="toggle !min-h-6 !px-2 text-[11px]"
										aria-pressed={laDecisionYamlMode}
										onclick={toggleDecisionYamlMode}
									>
										{laDecisionYamlMode ? 'Visual editor' : 'Edit YAML'}
									</button>
								</div>
							</div>

							{#if laDecisionYamlMode}
								<textarea
									rows="10"
									spellcheck="false"
									class="w-full field font-mono text-xs leading-relaxed"
									bind:value={laDecisionYaml}></textarea>
								{#if laDecisionYamlError}
									<p
										class="text-[11px] font-semibold text-rose-600 dark:text-rose-400"
										role="alert"
									>
										{laDecisionYamlError}
									</p>
								{/if}
							{:else}
								<div class="space-y-2.5">
									{#each laDecisionQuestions as q, qi (qi)}
										<div class="space-y-2 rounded-lg border border-hairline surface-panel p-2.5">
											<div class="flex flex-wrap items-center gap-2">
												<input
													class="min-w-36 flex-1 field !py-1 font-mono text-xs"
													placeholder="question_key (e.g. needs_reply)"
													aria-label="Question key"
													bind:value={q.key}
													required
												/>
												<select
													class="field !py-1 text-xs"
													aria-label="Question type"
													value={q.type}
													onchange={(e) => {
														const next = e.currentTarget.value as 'noul' | 'choice';
														q.type = next;
														if (next === 'choice' && !q.options.length) {
															q.options = [
																{ key: 'option_a', description: '' },
																{ key: 'option_b', description: '' }
															];
														}
													}}
												>
													<option value="noul">Yes / No (0–1 probability)</option>
													<option value="choice">Multiple choice (options)</option>
												</select>
												<button
													type="button"
													class="btn-quiet !min-h-7 !px-2 text-xs hover:!text-rose-600"
													onclick={() => removeDecisionQuestion(qi)}
												>
													Remove
												</button>
											</div>

											<textarea
												rows="2"
												class="w-full field text-xs"
												placeholder="Instructions for the decision model to judge…"
												bind:value={q.instructions}
												required></textarea>

											{#if q.type === 'choice'}
												<div class="space-y-1.5 pl-2">
													<div class="flex items-center justify-between">
														<span class="text-[10px] font-bold tracking-wider muted uppercase">
															Options & criteria
														</span>
														<button
															type="button"
															class="btn-quiet !min-h-6 !px-1.5 text-[11px]"
															onclick={() => addChoiceOption(qi)}
														>
															+ Add option
														</button>
													</div>
													{#each q.options as opt, oi (oi)}
														<div class="flex items-center gap-1.5">
															<input
																class="w-28 shrink-0 field !py-1 font-mono text-xs"
																placeholder="key"
																aria-label="Option key"
																bind:value={opt.key}
																required
															/>
															<input
																class="min-w-0 flex-1 field !py-1 text-xs"
																placeholder="When should the model pick this option?"
																aria-label="Option criteria"
																bind:value={opt.description}
																required
															/>
															<button
																type="button"
																class="btn-quiet !min-h-6 !px-1.5 text-xs hover:!text-rose-600"
																aria-label="Remove option"
																onclick={() => removeChoiceOption(qi, oi)}
															>
																✕
															</button>
														</div>
													{/each}
												</div>
											{/if}
										</div>
									{/each}

									<button type="button" class="btn !min-h-7 text-xs" onclick={addDecisionQuestion}>
										+ Add question
									</button>
								</div>
							{/if}

							{#if celHintPaths.length}
								<div class="rounded-md bg-blue-500/8 px-2.5 py-1.5 text-[11px]">
									<span class="font-semibold text-blue-700 dark:text-blue-300">
										Branch on these in YAML rules:
									</span>
									<span class="ml-1 font-mono muted">{celHintPaths.join(' · ')}</span>
								</div>
							{/if}

							<label class="grid gap-1 pt-1 text-xs font-semibold">
								Custom state template (optional Mustache — leave blank for default conversation &
								contact state)
								<textarea
									rows="2"
									class="w-full field font-mono text-xs"
									placeholder="Leave blank to send Yapiba's structured conversation + contact state"
									bind:value={laUserTemplate}></textarea>
							</label>
						</div>
					{/if}

					<div class="flex justify-end gap-2">
						<button type="button" class="btn-quiet" onclick={() => (addingLocal = false)}>
							Cancel
						</button>
						<button class="btn-primary" disabled={!laName.trim() || !laProviderId}>
							{editLocalId ? 'Save changes' : 'Create local agent'}
						</button>
					</div>
				</form>
			</SectionCard>
		{/if}

		{#each localAgents as agent (agent.id)}
			{@const provider = providerById(agent.providerId)}
			{@const isTesting = testingLocalId === agent.id}
			<section class="overflow-hidden card">
				<div class="flex flex-wrap items-center gap-2.5 px-3.5 py-3">
					<span
						aria-hidden="true"
						class={[
							'size-2 shrink-0 rounded-full',
							agent.enabled ? 'bg-emerald-500' : 'bg-slate-400'
						]}
					></span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-1.5">
							<h3 class="text-sm font-bold">{agent.name}</h3>
							<code class="rounded bg-slate-500/10 px-1.5 py-0.5 font-mono text-[11px]">
								{agent.slug}
							</code>
							<span class="pill-clause text-[10px]">
								{agent.kind === 'decision' ? 'Decision model' : 'Prompt agent'}
							</span>
						</div>
						<p class="mt-0.5 text-xs muted">
							{provider ? provider.name : 'Missing endpoint'} ·
							{agent.model || provider?.defaultModel || 'default model'} · {agent.scopes.length} scopes
						</p>
						{#if agent.kind === 'decision' && agent.decisionQuestions}
							<div class="mt-1 flex flex-wrap gap-1">
								{#each Object.entries(agent.decisionQuestions) as [qKey, qDef] (qKey)}
									<span class="pill-clause font-mono text-[10px]">
										{qKey}{qDef.type === 'choice'
											? ` (${Object.keys(qDef.criteria).join('/')})`
											: ' (0–1)'}
									</span>
								{/each}
							</div>
						{/if}
					</div>
					<div class="flex items-center gap-1.5">
						<button
							type="button"
							class="toggle !min-h-7 !px-2.5 text-xs"
							aria-pressed={isTesting}
							onclick={() => {
								testingLocalId = isTesting ? null : agent.id;
								testLocalOutput = '';
							}}
						>
							Test
						</button>
						<button
							type="button"
							class="btn-quiet !min-h-7 !px-2.5 text-xs"
							onclick={() => startEditLocalAgent(agent)}
						>
							Edit
						</button>
						<Switch
							checked={agent.enabled}
							label="{agent.name} {agent.enabled ? 'is on' : 'is off'}"
							onchange={() =>
								call(`/api/local-agents/${agent.id}`, 'PATCH', { enabled: !agent.enabled }).then(
									load
								)}
						/>
						<button
							type="button"
							class="btn-quiet !min-h-7 hover:!text-rose-600"
							onclick={() => call(`/api/local-agents/${agent.id}`, 'DELETE').then(load)}
						>
							Remove
						</button>
					</div>
				</div>

				{#if agent.promptHistory.length}
					<details class="border-t border-hairline px-3.5 py-2 text-xs">
						<summary class="cursor-pointer font-semibold">
							Earlier prompts ({agent.promptHistory.length})
						</summary>
						<ul class="mt-2 space-y-2">
							{#each agent.promptHistory as version (version.at)}
								<li class="space-y-1.5 card-subtle p-2.5">
									<div class="flex flex-wrap items-center gap-2">
										<span class="muted">
											Written by {version.by || 'you'} · replaced {when(version.at)}
										</span>
										<button
											type="button"
											class="ml-auto btn !min-h-7 text-xs"
											onclick={() => restorePrompt(agent, version)}
										>
											Restore
										</button>
									</div>
									{#each [['System prompt', version.systemPrompt], ['Prompt template', version.userPromptTemplate]] as [label, words] (label)}
										<p class="eyebrow">{label}</p>
										<pre
											class="max-h-32 overflow-auto font-mono text-[11px] leading-snug break-words whitespace-pre-wrap">{words ||
												'(empty)'}</pre>
									{/each}
								</li>
							{/each}
						</ul>
					</details>
				{/if}

				{#if isTesting}
					<div class="space-y-2.5 border-t border-hairline bg-blue-500/5 px-3.5 py-3 text-xs">
						<div class="flex flex-wrap items-center gap-2">
							<ContactPicker
								value={testPersonId}
								onpick={(id) => (testPersonId = id)}
								placeholder="No specific contact"
								class="min-w-44"
							/>
							<button
								type="button"
								class="btn !min-h-7 text-xs"
								disabled={testLocalBusy}
								onclick={() => runLocalTest(agent.id, true)}
							>
								Preview context
							</button>
							<button
								type="button"
								class="btn-primary !min-h-7 text-xs"
								disabled={testLocalBusy}
								onclick={() => runLocalTest(agent.id, false)}
							>
								{testLocalBusy ? 'Running…' : 'Run agent'}
							</button>
						</div>
						{#if testLocalOutput}
							<pre
								class="max-h-64 overflow-auto rounded-lg border border-hairline surface-panel p-2.5 font-mono text-[11px] leading-snug break-words whitespace-pre-wrap">{testLocalOutput}</pre>
						{/if}
					</div>
				{/if}
			</section>
		{:else}
			{#if providers.length && !addingLocal}
				<div class="card p-6 text-center">
					<p class="text-sm font-semibold">No local agents yet</p>
					<p class="mt-1 text-xs muted">
						Create a prompt or decision agent and reference its slug in any YAML rule.
					</p>
					<button class="mt-3 btn-primary" onclick={startNewLocalAgent}>+ Add local agent</button>
				</div>
			{/if}
		{/each}

		<!-- TAB 2: MODEL ENDPOINTS -->
	{:else if tab === 'endpoints'}
		<div class="flex flex-wrap items-center justify-between gap-2">
			<p class="text-xs muted">
				OpenAI-compatible chat servers and <code class="font-mono text-[11px]">/v1/systemone</code>
				decision servers. API keys are encrypted at rest.
			</p>
			<div class="flex flex-wrap gap-1.5">
				<button type="button" class="btn-primary !min-h-7 text-xs" onclick={startAddProvider}>
					+ Add endpoint
				</button>
			</div>
		</div>

		{#if addingProvider}
			<SectionCard title={editProviderId ? 'Edit model endpoint' : 'New model endpoint'}>
				<form class="space-y-3" onsubmit={saveProvider}>
					<div class="grid gap-3 sm:grid-cols-2">
						<label class="grid gap-1 text-xs font-semibold">
							Name
							<input class="w-full field" bind:value={pName} maxlength="80" required />
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							Protocol
							<select class="w-full field" bind:value={pKind}>
								<option value="openai-chat">OpenAI-compatible (/v1/chat/completions)</option>
								<option value="systemone-decision">Decision model (/v1/systemone)</option>
							</select>
						</label>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<label class="grid gap-1 text-xs font-semibold">
							Base URL
							<input
								class="w-full field font-mono"
								placeholder="https://api.openai.com/v1 or http://localhost:8080"
								bind:value={pUrl}
								required
							/>
						</label>
						<label class="grid gap-1 text-xs font-semibold">
							Default model
							<input
								class="w-full field font-mono"
								placeholder="e.g. gpt-4.1-mini or Kev-4B-decider"
								bind:value={pModel}
							/>
						</label>
					</div>
					<label class="grid gap-1 text-xs font-semibold">
						API key (optional for local servers; leave blank on edit to keep existing)
						<input
							type="password"
							autocomplete="off"
							class="w-full field font-mono"
							placeholder="sk-…"
							bind:value={pKey}
						/>
					</label>
					<label class="flex cursor-pointer items-start gap-2 text-xs">
						<input type="checkbox" class="mt-0.5" bind:checked={pAllowExternal} />
						<span>
							<strong>Allow private text externally</strong> — required only if this is a non-home-network
							endpoint and you want local agents to send message text or contact notes to it.
						</span>
					</label>
					<div class="flex justify-end gap-2">
						<button
							type="button"
							class="btn-quiet"
							onclick={() => {
								addingProvider = false;
								editProviderId = null;
							}}
						>
							Cancel
						</button>
						<button class="btn-primary" disabled={!pName.trim() || !pUrl.trim()}>
							{editProviderId ? 'Save endpoint' : 'Add endpoint'}
						</button>
					</div>
				</form>
			</SectionCard>
		{/if}

		{#each providers as p (p.id)}
			{@const probe = providerProbe[p.id]}
			<section class="overflow-hidden card">
				<div class="flex flex-wrap items-center gap-2.5 px-3.5 py-3">
					<span
						aria-hidden="true"
						class={['size-2 shrink-0 rounded-full', p.enabled ? 'bg-emerald-500' : 'bg-slate-400']}
					></span>
					<div class="min-w-0 flex-1">
						<div class="flex flex-wrap items-center gap-1.5">
							<h3 class="text-sm font-bold">{p.name}</h3>
							<span
								class={[
									'chip ring-1 ring-inset',
									p.network === 'home'
										? 'bg-emerald-500/12 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300'
										: 'bg-amber-500/12 text-amber-800 ring-amber-500/25 dark:text-amber-300'
								]}
							>
								{p.network === 'home' ? 'Home network' : 'External'}
							</span>
							<span class="pill-clause text-[10px]">
								{p.kind === 'systemone-decision' ? '/v1/systemone' : 'OpenAI chat'}
							</span>
						</div>
						<p class="mt-0.5 truncate font-mono text-[11px] muted">
							{p.baseUrl}
							{p.defaultModel ? ` · ${p.defaultModel}` : ''}
							{p.hasKey ? ` · key ${p.keyHint}` : ' · no key'}
						</p>
					</div>
					<div class="flex items-center gap-1.5">
						<button
							type="button"
							class="btn !min-h-7 text-xs"
							disabled={testingProvider[p.id]}
							onclick={() => probeProvider(p)}
						>
							{testingProvider[p.id] ? 'Testing…' : 'Test'}
						</button>
						<button
							type="button"
							class="btn-quiet !min-h-7 text-xs"
							onclick={() => startEditProvider(p)}
						>
							Edit
						</button>
						<button
							type="button"
							class="btn-quiet !min-h-7 hover:!text-rose-600"
							onclick={() => call(`/api/providers/${p.id}`, 'DELETE').then(load)}
						>
							Remove
						</button>
					</div>
				</div>
				{#if probe}
					<div
						class="border-t border-hairline bg-slate-50/50 px-3.5 py-2 text-xs dark:bg-slate-900/40"
					>
						{#if probe.ok}
							<p class="font-semibold text-emerald-700 dark:text-emerald-400">
								Connected ({probe.latencyMs}ms)
								{#if probe.models.length}
									· {probe.models.length} models discovered
								{/if}
							</p>
							{#if probe.models.length}
								<p class="mt-1 truncate font-mono text-[11px] muted">
									{probe.models.slice(0, 8).join(', ')}
								</p>
							{/if}
						{:else}
							<p class="font-semibold text-rose-600 dark:text-rose-400">
								{probe.error} ({probe.latencyMs}ms)
							</p>
						{/if}
					</div>
				{/if}
			</section>
		{:else}
			{#if !addingProvider}
				<div class="card p-6 text-center">
					<p class="text-sm font-semibold">No model endpoints configured</p>
					<p class="mt-1 text-xs muted">Add an OpenAI-compatible API or a decision server.</p>
				</div>
			{/if}
		{/each}

		<!-- TAB 3: EXTERNAL MCP ACCESS -->
	{:else}
		{#if !agents.length && !adding}
			<div class="card p-6 text-center">
				<p class="text-sm font-semibold">No MCP agents connected yet</p>
				<p class="mt-1 text-xs muted">
					Each agent signs in at <code class="font-mono">/mcp</code> with its own token, and may do only
					what its scopes allow.
				</p>
				<button class="mt-3 btn-primary" onclick={() => (adding = true)}>+ Add MCP agent</button>
			</div>
		{:else}
			<div class="flex flex-wrap items-center justify-between gap-2">
				<p class="text-xs muted">
					Each agent signs in at <code class="font-mono">/mcp</code> with its own token, and may do only
					what its scopes allow.
				</p>
				<button
					type="button"
					class={adding ? 'btn' : 'btn-primary'}
					aria-expanded={adding}
					onclick={() => (adding = !adding)}
				>
					{adding ? 'Close' : '+ Add MCP agent'}
				</button>
			</div>
		{/if}

		{#if fresh}
			<div class="space-y-2.5 card !border-blue-500/60 bg-blue-500/5 p-3.5" role="status">
				<div class="flex items-center justify-between gap-2">
					<p class="text-xs font-bold text-blue-700 dark:text-blue-300">
						New token for {fresh.agent} — shown once only
					</p>
					<CopyButton value={fresh.token} label="Copy token" />
				</div>
				<code
					class="block rounded-lg border border-hairline bg-white/80 p-2.5 font-mono text-xs break-all select-all dark:bg-slate-950/80"
				>
					{fresh.token}
				</code>
				<div class="flex justify-end">
					<button class="btn" onclick={() => (fresh = null)}>I have saved it</button>
				</div>
			</div>
		{/if}

		{#if adding}
			<SectionCard title="New MCP agent">
				<form class="space-y-3" onsubmit={addMcp}>
					<label class="grid gap-1 text-xs font-semibold">
						Name
						<!-- svelte-ignore a11y_autofocus -->
						<input
							class="w-full field"
							placeholder="e.g. Claude Desktop or Daily Digest"
							bind:value={name}
							maxlength="60"
							autofocus
							required
						/>
					</label>
					<div class="flex flex-wrap items-center justify-between gap-2">
						<span class="eyebrow">Permission presets</span>
						<div class="flex flex-wrap gap-1.5">
							<button
								type="button"
								class="btn-quiet !min-h-6 !px-2 text-[11px]"
								onclick={() => pickScopePreset('readonly')}
							>
								Read only
							</button>
							<button
								type="button"
								class="btn-quiet !min-h-6 !px-2 text-[11px]"
								onclick={() => pickScopePreset('propose')}
							>
								Read + Propose
							</button>
							<button
								type="button"
								class="btn-quiet !min-h-6 !px-2 text-[11px]"
								onclick={() => pickScopePreset('full')}
							>
								Full access (write + send)
							</button>
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						{#each groupedScopes as [group, list] (group)}
							<fieldset class="space-y-1.5 card-subtle p-2.5">
								<legend class="px-1 eyebrow">{group}</legend>
								{#each list as scope (scope)}
									{@const meta = WORDS[scope]}
									<label class="flex cursor-pointer items-start gap-2 text-xs">
										<input type="checkbox" class="mt-0.5" value={scope} bind:group={picked} />
										<span class="flex-1">
											{meta?.label ?? scope}
											{#if meta?.badge === 'send'}
												<span
													class="ml-1 chip bg-amber-500/15 text-[10px] text-amber-800 ring-1 ring-amber-500/30 ring-inset dark:text-amber-300"
												>
													Send
												</span>
											{:else if meta?.badge === 'write'}
												<span
													class="ml-1 chip bg-blue-500/12 text-[10px] text-blue-700 ring-1 ring-blue-500/25 ring-inset dark:text-blue-300"
												>
													Write
												</span>
											{/if}
										</span>
									</label>
								{/each}
							</fieldset>
						{/each}
					</div>
					{#if steerable(picked)}
						<p role="alert" class="text-xs font-semibold text-amber-800 dark:text-amber-300">
							{STEER_WARNING}
						</p>
					{/if}
					<div class="flex justify-end gap-2">
						<button type="button" class="btn-quiet" onclick={() => (adding = false)}>Cancel</button>
						<button class="btn-primary" disabled={!name.trim()}>Create agent</button>
					</div>
				</form>
			</SectionCard>
		{/if}

		{#each agents as agent (agent.id)}
			{@const activeTokens = agent.tokens.filter((t) => !t.revokedAt)}
			{@const revokedTokens = agent.tokens.filter((t) => t.revokedAt)}
			{@const scopesOpen = !!expandedScopes[agent.id]}
			<section class="overflow-hidden card">
				<div class="flex flex-wrap items-center gap-2.5 px-3.5 py-3">
					<span
						aria-hidden="true"
						class={[
							'size-2 shrink-0 rounded-full',
							agent.enabled ? 'bg-emerald-500' : 'bg-slate-400'
						]}
					></span>
					<h3 class="text-sm font-bold">{agent.name}</h3>
					<span class="pill-clause">
						{agent.scopes.length}
						{agent.scopes.length === 1 ? 'scope' : 'scopes'}
					</span>
					<span class="pill-clause">
						{activeTokens.length} active {activeTokens.length === 1 ? 'token' : 'tokens'}
					</span>
					<div class="ml-auto flex items-center gap-2">
						<Switch
							checked={agent.enabled}
							label="{agent.name} {agent.enabled ? 'is on' : 'is off'}"
							onchange={() => changeMcp(agent, { enabled: !agent.enabled })}
						/>
						<button
							class={['btn-quiet', removing === agent.id && '!text-rose-600 dark:!text-rose-400']}
							onclick={() => removeMcp(agent)}
						>
							{removing === agent.id ? 'Confirm remove?' : 'Remove'}
						</button>
					</div>
				</div>

				<div class="space-y-3 border-t border-hairline px-3.5 py-3">
					<div>
						<div class="flex items-center justify-between gap-2">
							<span class="eyebrow">Permissions</span>
							<button
								type="button"
								class="btn-quiet !min-h-6 !px-2"
								aria-expanded={scopesOpen}
								onclick={() => (expandedScopes[agent.id] = !scopesOpen)}
							>
								{scopesOpen ? 'Done editing' : 'Edit scopes'}
							</button>
						</div>
						{#if scopesOpen}
							<div class="mt-2 grid gap-2.5 sm:grid-cols-2">
								{#each groupedScopes as [group, list] (group)}
									<fieldset class="space-y-1.5 card-subtle p-2.5">
										<legend class="px-1 eyebrow">{group}</legend>
										{#each list as scope (scope)}
											{@const meta = WORDS[scope]}
											<label class="flex cursor-pointer items-start gap-2 text-xs">
												<input
													type="checkbox"
													class="mt-0.5"
													checked={agent.scopes.includes(scope)}
													onchange={() => toggleMcpScope(agent, scope)}
												/>
												<span class="flex-1">
													{meta?.label ?? scope}
													{#if meta?.badge === 'send'}
														<span
															class="ml-1 chip bg-amber-500/15 text-[10px] text-amber-800 ring-1 ring-amber-500/30 ring-inset dark:text-amber-300"
														>
															Send
														</span>
													{:else if meta?.badge === 'write'}
														<span
															class="ml-1 chip bg-blue-500/12 text-[10px] text-blue-700 ring-1 ring-blue-500/25 ring-inset dark:text-blue-300"
														>
															Write
														</span>
													{/if}
												</span>
											</label>
										{/each}
									</fieldset>
								{/each}
							</div>
						{:else}
							<div class="mt-1.5 flex flex-wrap gap-1">
								{#each agent.scopes as scope (scope)}
									{@const badge = WORDS[scope]?.badge}
									<span
										class={[
											'text-[11px]',
											badge === 'send'
												? 'chip bg-amber-500/15 font-mono text-amber-800 ring-1 ring-amber-500/30 ring-inset dark:text-amber-300'
												: badge === 'write'
													? 'chip bg-blue-500/12 font-mono text-blue-700 ring-1 ring-blue-500/25 ring-inset dark:text-blue-300'
													: 'pill-clause'
										]}
									>
										{scope}
									</span>
								{:else}
									<span class="text-xs muted">No permissions granted.</span>
								{/each}
							</div>
						{/if}
					</div>

					{#if steerable(agent.scopes)}
						<p role="alert" class="text-xs font-semibold text-amber-800 dark:text-amber-300">
							{STEER_WARNING}
						</p>
					{/if}
					<div class="border-t border-hairline pt-3">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="eyebrow">Tokens</span>
							<div class="flex gap-1.5">
								<button class="btn !min-h-7" onclick={() => issue(agent, 30)}>
									+ 30-day token
								</button>
								<button class="btn-quiet !min-h-7" onclick={() => issue(agent, 365)}>
									+ 1-year
								</button>
							</div>
						</div>
						{#if activeTokens.length}
							<ul class="mt-2 divide-y divide-slate-200/70 dark:divide-slate-800/80">
								{#each activeTokens as token (token.id)}
									<li class="flex flex-wrap items-center gap-2 py-1.5 text-xs">
										<code class="rounded bg-slate-500/10 px-1.5 py-0.5 font-mono text-[11px]">
											{token.prefix}…
										</code>
										<span class="muted">
											{token.expiresAt ? `Ends ${when(token.expiresAt)}` : 'No expiry'}
											{token.lastUsedAt
												? ` · last used ${when(token.lastUsedAt)}`
												: ' · never used'}
										</span>
										<button class="ml-auto btn-quiet !min-h-7" onclick={() => revoke(agent, token)}>
											Revoke
										</button>
									</li>
								{/each}
							</ul>
						{:else}
							<p class="mt-1.5 text-xs muted">No active tokens.</p>
						{/if}
						{#each connections.filter((c) => c.agentId === agent.id) as grant (grant.id)}
							<div class="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
								<span class="chip">Connector</span>
								<span>{grant.client}</span>
								<span class="muted">
									{grant.lastUsedAt ? `last used ${when(grant.lastUsedAt)}` : 'never used'}
								</span>
								<button
									class="ml-auto btn-quiet !min-h-7"
									onclick={() => endConnection(agent, grant)}
								>
									Disconnect
								</button>
							</div>
						{/each}
						{#if revokedTokens.length}
							<button
								type="button"
								class="mt-1 btn-quiet !min-h-6 !px-1 text-[11px]"
								onclick={() => (showRevoked[agent.id] = !showRevoked[agent.id])}
							>
								{showRevoked[agent.id]
									? 'Hide revoked tokens'
									: `Show ${revokedTokens.length} revoked`}
							</button>
							{#if showRevoked[agent.id]}
								<ul class="mt-1 space-y-1 opacity-60">
									{#each revokedTokens as token (token.id)}
										<li class="flex items-center gap-2 text-xs">
											<code class="font-mono text-[11px] line-through">{token.prefix}…</code>
											<span class="muted">Revoked</span>
										</li>
									{/each}
								</ul>
							{/if}
						{/if}
					</div>
				</div>
			</section>
		{/each}
	{/if}

	<SectionCard
		title="Recent activity"
		badge={events.length || undefined}
		collapsible
		bind:open={logOpen}
	>
		{#if events.length}
			<ul class="-my-1 divide-y divide-slate-200/70 dark:divide-slate-800/80">
				{#each events as event (event.id)}
					<li class="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 py-2 text-xs">
						<span class="w-36 shrink-0 muted tabular-nums">{when(event.at)}</span>
						<span class="font-semibold">{event.who}</span>
						<span class="font-mono text-[11px] muted">{event.action}</span>
						{#if event.detail?.changed}
							<span class="min-w-0 break-words muted">
								{event.detail.name ? `${event.detail.name}: ` : ''}{event.detail.changed}
							</span>
						{/if}
						{#if event.result !== 'ok'}
							<span
								class="ml-auto chip bg-amber-500/15 text-amber-800 ring-1 ring-amber-500/25 ring-inset dark:text-amber-300"
							>
								{event.result}
							</span>
						{/if}
					</li>
				{/each}
			</ul>
		{:else}
			<p class="text-xs muted">No agent or automation calls recorded yet.</p>
		{/if}
	</SectionCard>
</section>

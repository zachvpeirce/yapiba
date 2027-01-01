/**
 * What may be changed about a local agent on an MCP agent's behalf: by `agents:write` at once, or
 * by `agents:propose` once the owner taps Apply. Both come through here. Anything not named in
 * these schemas, such as the endpoint or data scopes of an existing agent, stays the owner's.
 */
import { z } from 'zod';
import type { Db } from '../db/index.ts';
import { listProviders, resolveNetworkZone, type ProviderView } from './providers.ts';
import { localAgentBodySchema } from './schema.ts';
import {
	createLocalAgent,
	getLocalAgent,
	listLocalAgents,
	LOCAL_AGENT_SCOPES,
	LocalAgentError,
	PRIVATE_TEXT_SCOPES,
	updateLocalAgent,
	type LocalAgentInput,
	type LocalAgentView
} from './store.ts';

const body = localAgentBodySchema.shape;

export const editableShape = {
	name: body.name.optional(),
	description: body.description,
	systemPrompt: body.systemPrompt,
	userPromptTemplate: body.userPromptTemplate,
	outputMode: body.outputMode,
	outputSchema: body.outputSchema,
	decisionQuestions: body.decisionQuestions,
	temperature: body.temperature,
	maxTokens: body.maxTokens,
	enabled: body.enabled,
	notesLimit: z.number().int().min(0).max(20).optional(),
	messagesLimit: z.number().int().min(0).max(40).optional()
};

/** Only for a new agent: what it is and what it may read is fixed once it exists. */
export const newShape = {
	kind: body.kind.optional(),
	slug: body.slug,
	endpointId: z.string().min(1).max(100).optional(),
	model: z.string().min(1).max(160).optional(),
	scopes: z.array(z.enum(LOCAL_AGENT_SCOPES)).max(20).optional()
};

export const agentChangeSchema = z.strictObject({
	/** Absent for a new agent. */
	agentId: z.string().min(1).max(100).optional(),
	set: z.strictObject({ ...editableShape, ...newShape })
});
export type AgentChange = z.infer<typeof agentChangeSchema>;

/** The models already in use on an endpoint: its own default, and those agents were given. */
export function configuredModels(provider: ProviderView, agents: LocalAgentView[]): string[] {
	const used = agents.filter((a) => a.providerId === provider.id).map((a) => a.model);
	return [...new Set([provider.defaultModel, ...used])].filter((m): m is string => !!m);
}

/** Ids, names and models only: never an address or a key. */
export async function usableEndpoints(db: Db, ownerId: string) {
	const [providers, agents] = await Promise.all([
		listProviders(db, ownerId),
		listLocalAgents(db, ownerId)
	]);
	return providers
		.filter((p) => p.enabled)
		.map((p) => ({
			id: p.id,
			name: p.name,
			kind: p.kind === 'systemone-decision' ? ('decision' as const) : ('chat' as const),
			models: configuredModels(p, agents)
		}));
}

const limitsOf = (set: AgentChange['set']) => ({
	...(set.notesLimit !== undefined && { notesLimit: set.notesLimit }),
	...(set.messagesLimit !== undefined && { messagesLimit: set.messagesLimit })
});

/** The fields both a new agent and a change to one take, as the store names them. */
function plain(set: AgentChange['set']): Partial<LocalAgentInput> {
	const {
		notesLimit: _n,
		messagesLimit: _m,
		kind: _k,
		slug: _s,
		endpointId: _e,
		model: _o,
		scopes: _c,
		...rest
	} = set;
	return rest;
}

/** Checks a change without making it. Returns the agent it changes, if it changes one. */
export async function checkAgentChange(
	db: Db,
	ownerId: string,
	change: AgentChange
): Promise<LocalAgentView | undefined> {
	const { agentId, set } = change;
	if (agentId) {
		const fixed = Object.keys(newShape).filter((k) => set[k as keyof typeof set] !== undefined);
		if (fixed.length)
			throw new LocalAgentError(
				`Only the owner can change ${fixed.join(', ')} on an agent that exists.`
			);
		if (!Object.values(set).some((v) => v !== undefined))
			throw new LocalAgentError('Nothing to change.');
		const found = await getLocalAgent(db, ownerId, agentId);
		if (!found) throw new LocalAgentError('There is no such local agent.');
		return found;
	}
	if (!set.name || !set.kind || !set.endpointId)
		throw new LocalAgentError('A new agent needs a name, a kind and an endpointId.');
	const provider = (await listProviders(db, ownerId)).find(
		(p) => p.id === set.endpointId && p.enabled
	);
	if (!provider) throw new LocalAgentError('Use an endpoint that is already set up.');
	if (set.kind === 'prompt' && provider.kind !== 'openai-chat')
		throw new LocalAgentError('A prompt agent needs a chat endpoint.');
	const models = configuredModels(provider, await listLocalAgents(db, ownerId));
	if (set.model !== undefined && !models.includes(set.model))
		throw new LocalAgentError('Use a model that is already set up on that endpoint.');
	if (
		!provider.allowExternalPrivateData &&
		set.scopes?.some((s) => PRIVATE_TEXT_SCOPES.includes(s)) &&
		(await resolveNetworkZone(provider.baseUrl)) === 'external'
	)
		throw new LocalAgentError('That endpoint is not allowed message text or notes.');
	return undefined;
}

/** Makes the change. `by` is the MCP agent's name, or '' when the owner wrote it. */
export async function applyAgentChange(
	db: Db,
	ownerId: string,
	change: AgentChange,
	by: string
): Promise<{ agent: LocalAgentView; changed: string[]; undo?: AgentChange }> {
	const current = await checkAgentChange(db, ownerId, change);
	const { set } = change;
	const changed = Object.entries(set)
		.filter(([, v]) => v !== undefined)
		.map(([k]) => k);
	const limits = limitsOf(set);

	if (!current) {
		const scopes = set.scopes ?? [];
		const agent = await createLocalAgent(
			db,
			ownerId,
			{
				...plain(set),
				name: set.name!,
				kind: set.kind!,
				slug: set.slug,
				providerId: set.endpointId!,
				model: set.model ?? null,
				// Never the screen's starting scopes: only what was asked for.
				scopes,
				contextConfig: { ...limits, includeNotes: scopes.includes('people:notes') }
			},
			by
		);
		return { agent, changed };
	}

	const agent = await updateLocalAgent(
		db,
		ownerId,
		current.id,
		{
			...plain(set),
			// The store replaces the whole context, so what was not asked for is carried over.
			...(Object.keys(limits).length && {
				contextConfig: { ...current.contextConfig, ...limits }
			})
		},
		by
	);
	if (!agent) throw new LocalAgentError('There is no such local agent.');
	const before: Record<string, unknown> = { ...current, ...current.contextConfig };
	return {
		agent,
		changed,
		undo: {
			agentId: current.id,
			set: Object.fromEntries(changed.map((k) => [k, before[k]]))
		}
	};
}

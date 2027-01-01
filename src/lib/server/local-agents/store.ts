/**
 * CRUD for Local Agents — named, scoped prompt or decision workers invoked by automations.
 * Local agents only ever hold read-only data scopes; they never hold send or write scopes.
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Scope } from '../access.ts';
import type { Db } from '../db/index.ts';
import {
	localAgent,
	type DecisionQuestionDef,
	type LocalAgentContextConfig,
	type LocalAgentOutputField,
	type PromptVersion
} from '../db/schema.ts';
import { getProviderRow } from './providers.ts';

/** Read-only scopes a local agent may hold to augment its context. No write/send scopes exist. */
export const LOCAL_AGENT_SCOPES = [
	'people:read',
	'people:notes',
	'tasks:read',
	'messages:meta',
	'messages:read',
	'channels:read'
] as const satisfies readonly Scope[];

export type LocalAgentScope = (typeof LOCAL_AGENT_SCOPES)[number];

/** Scopes containing sensitive free-text that require explicit opt-in on external endpoints. */
export const PRIVATE_TEXT_SCOPES: readonly LocalAgentScope[] = ['messages:read', 'people:notes'];

export const DEFAULT_CONTEXT_CONFIG: LocalAgentContextConfig = {
	includeProfile: true,
	includeNotes: false,
	notesLimit: 5,
	includeMessages: true,
	messagesLimit: 12,
	includeTasks: true,
	includeHistoryStats: true
};

export type LocalAgentView = {
	id: string;
	slug: string;
	name: string;
	description: string;
	kind: 'prompt' | 'decision';
	enabled: boolean;
	providerId: string;
	model: string | null;
	scopes: LocalAgentScope[];
	contextConfig: LocalAgentContextConfig;
	systemPrompt: string;
	userPromptTemplate: string;
	outputMode: 'text' | 'json';
	outputSchema: LocalAgentOutputField[] | null;
	decisionPreset: string | null;
	decisionQuestions: Record<string, DecisionQuestionDef> | null;
	temperature: number | null;
	maxTokens: number | null;
	createdAt: Date;
	updatedAt: Date;
	promptHistory: PromptVersion[];
};

/** How many earlier prompts are kept for one agent. */
export const KEPT_PROMPTS = 10;

/**
 * Puts a replaced version first. The newest one the owner wrote is never pushed out, so an agent
 * cannot bury it by changing the prompt over and over.
 */
export function keepPrompt(history: PromptVersion[], replaced: PromptVersion): PromptVersion[] {
	const all = [replaced, ...history];
	const kept = all.slice(0, KEPT_PROMPTS);
	const owners = all.find((v) => v.by === '');
	if (owners && !kept.includes(owners)) kept[kept.length - 1] = owners;
	return kept;
}

export class LocalAgentError extends Error {}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const NAME_RE = /^[\p{L}\p{N} ._'()/-]{1,80}$/u;

const knownScopes = (scopes: readonly string[]): LocalAgentScope[] =>
	LOCAL_AGENT_SCOPES.filter((s) => scopes.includes(s));

function normalizeSlug(raw: string): string {
	const s = raw.trim().toLowerCase().replace(/\s+/g, '-');
	if (!SLUG_RE.test(s)) {
		throw new LocalAgentError(
			'Slug must start with a letter or number and use only lowercase letters, numbers, dots, hyphens, or underscores.'
		);
	}
	return s;
}

function normalizeContext(input?: Partial<LocalAgentContextConfig>): LocalAgentContextConfig {
	return {
		includeProfile: input?.includeProfile ?? DEFAULT_CONTEXT_CONFIG.includeProfile,
		includeNotes: input?.includeNotes ?? DEFAULT_CONTEXT_CONFIG.includeNotes,
		notesLimit: Math.max(
			0,
			Math.min(20, Math.round(input?.notesLimit ?? DEFAULT_CONTEXT_CONFIG.notesLimit))
		),
		includeMessages: input?.includeMessages ?? DEFAULT_CONTEXT_CONFIG.includeMessages,
		messagesLimit: Math.max(
			0,
			Math.min(40, Math.round(input?.messagesLimit ?? DEFAULT_CONTEXT_CONFIG.messagesLimit))
		),
		includeTasks: input?.includeTasks ?? DEFAULT_CONTEXT_CONFIG.includeTasks,
		includeHistoryStats: input?.includeHistoryStats ?? DEFAULT_CONTEXT_CONFIG.includeHistoryStats
	};
}

function toView(row: typeof localAgent.$inferSelect): LocalAgentView {
	return {
		id: row.id,
		slug: row.slug,
		name: row.name,
		description: row.description,
		kind: row.kind,
		enabled: row.enabled,
		providerId: row.providerId,
		model: row.model,
		scopes: knownScopes(row.scopes),
		contextConfig: normalizeContext(row.contextConfig),
		systemPrompt: row.systemPrompt,
		userPromptTemplate: row.userPromptTemplate,
		outputMode: row.outputMode,
		outputSchema: row.outputSchema ?? null,
		decisionPreset: row.decisionPreset ?? null,
		decisionQuestions: row.decisionQuestions ?? null,
		temperature: row.temperatureTenths !== null ? row.temperatureTenths / 10 : null,
		maxTokens: row.maxTokens ?? null,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt,
		promptHistory: row.promptHistory
	};
}

export async function listLocalAgents(db: Db, ownerId: string): Promise<LocalAgentView[]> {
	const rows = await db
		.select()
		.from(localAgent)
		.where(eq(localAgent.ownerId, ownerId))
		.orderBy(asc(localAgent.createdAt), asc(localAgent.name));
	return rows.map(toView);
}

export async function getLocalAgent(
	db: Db,
	ownerId: string,
	id: string
): Promise<LocalAgentView | null> {
	const [row] = await db
		.select()
		.from(localAgent)
		.where(and(eq(localAgent.ownerId, ownerId), eq(localAgent.id, id)));
	return row ? toView(row) : null;
}

export async function getLocalAgentBySlugOrId(
	db: Db,
	ownerId: string,
	slugOrId: string
): Promise<LocalAgentView | null> {
	const clean = slugOrId.trim();
	const [bySlug] = await db
		.select()
		.from(localAgent)
		.where(and(eq(localAgent.ownerId, ownerId), eq(localAgent.slug, clean.toLowerCase())));
	if (bySlug) return toView(bySlug);
	return getLocalAgent(db, ownerId, clean);
}

export type LocalAgentInput = {
	name: string;
	slug?: string;
	description?: string;
	kind: 'prompt' | 'decision';
	enabled?: boolean;
	providerId: string;
	model?: string | null;
	scopes?: string[];
	contextConfig?: Partial<LocalAgentContextConfig>;
	systemPrompt?: string;
	userPromptTemplate?: string;
	outputMode?: 'text' | 'json';
	outputSchema?: LocalAgentOutputField[] | null;
	decisionPreset?: string | null;
	decisionQuestions?: Record<string, DecisionQuestionDef> | null;
	temperature?: number | null;
	maxTokens?: number | null;
};

export async function createLocalAgent(
	db: Db,
	ownerId: string,
	input: LocalAgentInput,
	/** The MCP agent making it; '' when it is the owner. */
	by = ''
): Promise<LocalAgentView> {
	const name = input.name.trim();
	if (!NAME_RE.test(name)) throw new LocalAgentError('Give the local agent a short name.');
	const slug = normalizeSlug(
		input.slug?.trim() ||
			name
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '')
	);
	const provider = await getProviderRow(db, ownerId, input.providerId);
	if (!provider) throw new LocalAgentError('Selected model endpoint was not found.');

	const existing = await getLocalAgentBySlugOrId(db, ownerId, slug);
	if (existing && existing.slug === slug) {
		throw new LocalAgentError(`A local agent with slug "${slug}" already exists.`);
	}

	const id = crypto.randomUUID();
	const [row] = await db
		.insert(localAgent)
		.values({
			ownerId,
			id,
			promptBy: by,
			slug,
			name,
			description: (input.description ?? '').trim().slice(0, 400),
			kind: input.kind,
			enabled: input.enabled ?? true,
			providerId: provider.id,
			model: input.model?.trim() ? input.model.trim().slice(0, 160) : null,
			scopes: knownScopes(input.scopes ?? ['people:read', 'messages:meta', 'tasks:read']),
			contextConfig: normalizeContext(input.contextConfig),
			systemPrompt: (input.systemPrompt ?? '').slice(0, 8000),
			userPromptTemplate: (input.userPromptTemplate ?? '').slice(0, 8000),
			outputMode: input.outputMode ?? 'text',
			outputSchema: input.outputSchema ?? null,
			decisionPreset: input.decisionPreset?.trim() || null,
			decisionQuestions: input.decisionQuestions ?? null,
			temperatureTenths:
				typeof input.temperature === 'number'
					? Math.max(0, Math.min(20, Math.round(input.temperature * 10)))
					: null,
			maxTokens:
				typeof input.maxTokens === 'number'
					? Math.max(32, Math.min(8192, Math.round(input.maxTokens)))
					: null
		})
		.returning();
	return toView(row);
}

export async function updateLocalAgent(
	db: Db,
	ownerId: string,
	id: string,
	patch: Partial<LocalAgentInput>,
	/** The MCP agent changing it; '' when it is the owner. */
	by = ''
): Promise<LocalAgentView | null> {
	const set: Partial<typeof localAgent.$inferInsert> = { updatedAt: new Date() };
	if (patch.name !== undefined) {
		const name = patch.name.trim();
		if (!NAME_RE.test(name)) throw new LocalAgentError('Give the local agent a short name.');
		set.name = name;
	}
	if (patch.slug !== undefined) {
		const slug = normalizeSlug(patch.slug);
		const existing = await getLocalAgentBySlugOrId(db, ownerId, slug);
		if (existing && existing.id !== id && existing.slug === slug) {
			throw new LocalAgentError(`A local agent with slug "${slug}" already exists.`);
		}
		set.slug = slug;
	}
	if (patch.description !== undefined) set.description = patch.description.trim().slice(0, 400);
	if (patch.kind !== undefined) set.kind = patch.kind;
	if (patch.enabled !== undefined) set.enabled = patch.enabled;
	if (patch.providerId !== undefined) {
		const provider = await getProviderRow(db, ownerId, patch.providerId);
		if (!provider) throw new LocalAgentError('Selected model endpoint was not found.');
		set.providerId = provider.id;
	}
	if (patch.model !== undefined)
		set.model = patch.model?.trim() ? patch.model.trim().slice(0, 160) : null;
	if (patch.scopes !== undefined) set.scopes = knownScopes(patch.scopes);
	if (patch.contextConfig !== undefined) set.contextConfig = normalizeContext(patch.contextConfig);
	if (patch.systemPrompt !== undefined) set.systemPrompt = patch.systemPrompt.slice(0, 8000);
	if (patch.userPromptTemplate !== undefined)
		set.userPromptTemplate = patch.userPromptTemplate.slice(0, 8000);
	if (patch.outputMode !== undefined) set.outputMode = patch.outputMode;
	if (patch.outputSchema !== undefined) set.outputSchema = patch.outputSchema;
	if (patch.decisionPreset !== undefined) set.decisionPreset = patch.decisionPreset?.trim() || null;
	if (patch.decisionQuestions !== undefined) set.decisionQuestions = patch.decisionQuestions;
	if (patch.temperature !== undefined) {
		set.temperatureTenths =
			typeof patch.temperature === 'number'
				? Math.max(0, Math.min(20, Math.round(patch.temperature * 10)))
				: null;
	}
	if (patch.maxTokens !== undefined) {
		set.maxTokens =
			typeof patch.maxTokens === 'number'
				? Math.max(32, Math.min(8192, Math.round(patch.maxTokens)))
				: null;
	}

	if (set.systemPrompt !== undefined || set.userPromptTemplate !== undefined) {
		const [had] = await db
			.select()
			.from(localAgent)
			.where(and(eq(localAgent.ownerId, ownerId), eq(localAgent.id, id)));
		if (
			had &&
			((set.systemPrompt ?? had.systemPrompt) !== had.systemPrompt ||
				(set.userPromptTemplate ?? had.userPromptTemplate) !== had.userPromptTemplate)
		) {
			set.promptBy = by;
			set.promptHistory = keepPrompt(had.promptHistory, {
				systemPrompt: had.systemPrompt,
				userPromptTemplate: had.userPromptTemplate,
				by: had.promptBy,
				at: new Date().toISOString()
			});
		}
	}

	const [row] = await db
		.update(localAgent)
		.set(set)
		.where(and(eq(localAgent.ownerId, ownerId), eq(localAgent.id, id)))
		.returning();
	return row ? toView(row) : null;
}

export async function removeLocalAgent(db: Db, ownerId: string, id: string): Promise<boolean> {
	const rows = await db
		.delete(localAgent)
		.where(and(eq(localAgent.ownerId, ownerId), eq(localAgent.id, id)))
		.returning({ id: localAgent.id });
	return rows.length > 0;
}

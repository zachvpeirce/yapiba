import { dev } from '$app/env';
import { error, json } from '@sveltejs/kit';
import { z } from 'zod';
import { decisionQuestionSchema } from '#lib/automations/schema.ts';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { getDb } from '#lib/server/db/index.ts';
import {
	createLocalAgent,
	listLocalAgents,
	LOCAL_AGENT_SCOPES,
	LocalAgentError
} from '#lib/server/local-agents/store.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	return json({
		localAgents: await listLocalAgents(await getDb(dev), who.ownerId),
		scopes: LOCAL_AGENT_SCOPES
	});
};

const outputFieldSchema = z.object({
	name: z.string().trim().min(1).max(60),
	type: z.enum(['string', 'number', 'boolean', 'enum']),
	description: z.string().max(300).optional(),
	values: z.array(z.string().min(1).max(80)).max(20).optional(),
	required: z.boolean().optional()
});

const contextConfigSchema = z.object({
	includeProfile: z.boolean().optional(),
	includeNotes: z.boolean().optional(),
	notesLimit: z.number().int().min(0).max(20).optional(),
	includeMessages: z.boolean().optional(),
	messagesLimit: z.number().int().min(0).max(40).optional(),
	includeTasks: z.boolean().optional(),
	includeHistoryStats: z.boolean().optional()
});

export const _localAgentBodySchema = z.object({
	name: z.string().min(1).max(100),
	slug: z.string().max(80).optional(),
	description: z.string().max(400).optional(),
	kind: z.enum(['prompt', 'decision']),
	enabled: z.boolean().optional(),
	providerId: z.string().min(1).max(100),
	model: z.string().max(160).nullable().optional(),
	scopes: z.array(z.string()).max(20).optional(),
	contextConfig: contextConfigSchema.optional(),
	systemPrompt: z.string().max(8000).optional(),
	userPromptTemplate: z.string().max(8000).optional(),
	outputMode: z.enum(['text', 'json']).optional(),
	outputSchema: z.array(outputFieldSchema).max(25).nullable().optional(),
	decisionPreset: z.string().max(60).nullable().optional(),
	decisionQuestions: z
		.record(z.string().min(1).max(60), decisionQuestionSchema)
		.nullable()
		.optional(),
	temperature: z.number().min(0).max(2).nullable().optional(),
	maxTokens: z.number().int().min(32).max(8192).nullable().optional()
});

export const POST: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const parsed = _localAgentBodySchema.safeParse(await event.request.json().catch(() => null));
	if (!parsed.success) error(400, 'Invalid local agent settings.');
	const db = await getDb(dev);
	try {
		const localAgent = await createLocalAgent(db, who.ownerId, parsed.data);
		await audit(db, { who, action: 'local_agent.create', target: localAgent.id, result: 'ok' });
		return json({ localAgent }, { status: 201 });
	} catch (err) {
		if (err instanceof LocalAgentError) error(400, err.message);
		throw err;
	}
};

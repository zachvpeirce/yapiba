/** What a local agent may be made of: the screens' API and the MCP tools both check with this. */
import { z } from 'zod';
import { decisionQuestionSchema } from '../../automations/schema.ts';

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

export const localAgentBodySchema = z.object({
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

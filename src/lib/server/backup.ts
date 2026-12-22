/**
 * The JSON backup: people with their linked chats, tasks, tiers, automation rules, local agents and
 * settings. Never messages, tokens, keys or the sending switch.
 *
 * Restoring adds what is missing and leaves what is already here; settings and tiers are taken from
 * the file. It cannot set anything off: rows are written directly, so no automation hears of them,
 * rules arrive switched off, and no model endpoint is allowed private data until you say so again.
 */
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseAutomationYaml, tiersNamed, triggersOf } from '../automations/index.ts';
import { tierSettingsSchema, type TierSettings } from '../tiers.ts';
import type { Db } from './db/index.ts';
import {
	automationRule,
	channelIdentity,
	channelSetting,
	localAgent,
	modelProvider,
	person,
	task,
	tierSetting
} from './db/schema.ts';
import { chosen, saveGeneral, storedGeneral } from './general.ts';
import { load, personSchema, taskSchema } from './records.ts';
import { loadTiers } from './tiers.ts';

export const FORMAT = 'yapiba-backup';
const VERSION = 1;

export class BackupError extends Error {}

const id = z.string().min(1).max(200);
const text = z.string().max(100_000);

const chatSchema = z.object({
	id,
	channel: z.string().min(1).max(80),
	handle: text,
	normalised: z.string().min(1).max(2000),
	name: text,
	contactId: id.nullable(),
	confirmed: z.boolean(),
	onContact: z.boolean(),
	rejected: z.array(id)
});

const ruleSchema = z.object({ id, yaml: text, sortOrder: z.number().int() });

const providerSchema = z.object({
	id,
	name: text,
	kind: z.enum(['openai-chat', 'systemone-decision']),
	baseUrl: z.string().max(2000),
	defaultModel: text,
	enabled: z.boolean()
});

const agentSchema = z.object({
	id,
	slug: id,
	name: text,
	description: text,
	kind: z.enum(['prompt', 'decision']),
	enabled: z.boolean(),
	providerId: id,
	model: text.nullable(),
	scopes: z.array(z.string().max(100)),
	contextConfig: z.object({
		includeProfile: z.boolean(),
		includeNotes: z.boolean(),
		notesLimit: z.number(),
		includeMessages: z.boolean(),
		messagesLimit: z.number(),
		includeTasks: z.boolean(),
		includeHistoryStats: z.boolean()
	}),
	systemPrompt: text,
	userPromptTemplate: text,
	outputMode: z.enum(['text', 'json']),
	outputSchema: z
		.array(
			z.object({
				name: z.string(),
				type: z.enum(['string', 'number', 'boolean', 'enum']),
				description: z.string().optional(),
				values: z.array(z.string()).optional(),
				required: z.boolean().optional()
			})
		)
		.nullable(),
	decisionPreset: text.nullable(),
	decisionQuestions: z
		.record(
			z.string(),
			z.discriminatedUnion('type', [
				z.object({ type: z.literal('noul'), instructions: text }),
				z.object({
					type: z.literal('choice'),
					instructions: text,
					criteria: z.record(z.string(), z.string())
				})
			])
		)
		.nullable(),
	temperatureTenths: z.number().int().nullable(),
	maxTokens: z.number().int().nullable()
});

// Each list is read one entry at a time, so one that cannot be read does not lose the rest.
const list = z.array(z.unknown()).default([]);
const fileSchema = z.object({
	format: z.literal(FORMAT),
	version: z.literal(VERSION),
	general: z.unknown().optional(),
	tiers: tierSettingsSchema.nullable().default(null),
	channelsOff: z.array(z.string().min(1).max(80)).default([]),
	people: list,
	tasks: list,
	linkedChats: list,
	rules: list,
	providers: list,
	agents: list
});

/** An address without anything that could be a password or key. */
function bare(address: string): string {
	try {
		const url = new URL(address);
		url.username = url.password = url.search = url.hash = '';
		return url.href;
	} catch {
		return '';
	}
}

export async function exportBackup(db: Db, ownerId: string, now = new Date()) {
	const { people, tasks } = await load(db, ownerId);
	const [ownTiers] = await db.select().from(tierSetting).where(eq(tierSetting.ownerId, ownerId));
	const chats = await db
		.select()
		.from(channelIdentity)
		.where(eq(channelIdentity.ownerId, ownerId))
		.orderBy(channelIdentity.channel, channelIdentity.normalised);
	const off = await db
		.select()
		.from(channelSetting)
		.where(and(eq(channelSetting.ownerId, ownerId), eq(channelSetting.enabled, false)))
		.orderBy(channelSetting.channel);
	const rules = await db
		.select()
		.from(automationRule)
		.where(eq(automationRule.ownerId, ownerId))
		.orderBy(automationRule.sortOrder, automationRule.id);
	const providers = await db
		.select()
		.from(modelProvider)
		.where(eq(modelProvider.ownerId, ownerId))
		.orderBy(modelProvider.id);
	const agents = await db
		.select()
		.from(localAgent)
		.where(eq(localAgent.ownerId, ownerId))
		.orderBy(localAgent.id);

	// The schemas name every field that goes in the file: anything else, such as a key, stays out.
	return {
		format: FORMAT,
		version: VERSION,
		exportedAt: now,
		general: await storedGeneral(db, ownerId),
		tiers: ownTiers ? await loadTiers(db, ownerId) : null,
		channelsOff: off.map((c) => c.channel),
		people,
		tasks,
		linkedChats: chats
			.filter((c) => c.contactId || c.rejected.length)
			.map((c) => chatSchema.parse(c)),
		rules: rules.map((r) => ruleSchema.parse(r)),
		providers: providers.map((p) => providerSchema.parse({ ...p, baseUrl: bare(p.baseUrl) })),
		agents: agents.map((a) => agentSchema.parse(a))
	};
}

export type Count = { added: number; kept: number; unreadable: number };
export type Restored = Record<
	'people' | 'tasks' | 'linkedChats' | 'rules' | 'providers' | 'agents',
	Count
>;

const none = (): Count => ({ added: 0, kept: 0, unreadable: 0 });

/** Reads each entry, writes the good ones, and counts what happened. */
async function each<T>(
	entries: unknown[],
	schema: z.ZodType<T>,
	write: (entry: T) => Promise<boolean>
): Promise<Count> {
	const count = none();
	for (const entry of entries) {
		const parsed = schema.safeParse(entry);
		if (!parsed.success) count.unreadable++;
		else if (await write(parsed.data)) count.added++;
		else count.kept++;
	}
	return count;
}

/** The file's tiers, plus any of yours that something here still names. */
async function restoreTiers(db: Db, ownerId: string, incoming: TierSettings) {
	const used = new Set<string>();
	for (const row of await db.select().from(person).where(eq(person.ownerId, ownerId))) {
		used.add((row.data as { tier: string }).tier);
	}
	for (const row of await db.select().from(task).where(eq(task.ownerId, ownerId))) {
		const tier = (row.data as { proposal?: { tier?: string } }).proposal?.tier;
		if (tier) used.add(tier);
	}
	for (const row of await db
		.select()
		.from(automationRule)
		.where(eq(automationRule.ownerId, ownerId))) {
		const parsed = parseAutomationYaml(row.yaml);
		if (parsed.ok) for (const tier of tiersNamed(parsed.config)) used.add(tier);
	}
	const names = new Set(incoming.tiers.map((t) => t.name.toLowerCase()));
	const mine = (await loadTiers(db, ownerId)).tiers.filter(
		(t) => used.has(t.name) && !names.has(t.name.toLowerCase())
	);
	const merged = tierSettingsSchema.safeParse({ ...incoming, tiers: [...incoming.tiers, ...mine] });
	if (!merged.success) {
		throw new BackupError('Your tiers and the backup’s together are more than 20.');
	}
	await db
		.insert(tierSetting)
		.values({ ownerId, data: merged.data })
		.onConflictDoUpdate({
			target: tierSetting.ownerId,
			set: { data: merged.data, updatedAt: sql`now()` }
		});
}

export async function importBackup(db: Db, ownerId: string, json: string): Promise<Restored> {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		throw new BackupError('That file is not a Yapiba backup.');
	}
	const parsed = fileSchema.safeParse(raw);
	if (!parsed.success) {
		throw new BackupError(
			'That file is not a Yapiba backup this version can read. Nothing was changed.'
		);
	}
	const file = parsed.data;

	// All or nothing.
	const restored = await db.transaction(async (tx) => {
		if (file.tiers) await restoreTiers(tx, ownerId, file.tiers);

		const people = await each(file.people, personSchema, async (data) => {
			const rows = await tx
				.insert(person)
				.values({ ownerId, id: data.id, data })
				.onConflictDoNothing()
				.returning({ id: person.id });
			return rows.length > 0;
		});
		const tasks = await each(file.tasks, taskSchema, async (data) => {
			const rows = await tx
				.insert(task)
				.values({ ownerId, id: data.id, data })
				.onConflictDoNothing()
				.returning({ id: task.id });
			return rows.length > 0;
		});

		const known = new Set(
			(await tx.select({ id: person.id }).from(person).where(eq(person.ownerId, ownerId))).map(
				(p) => p.id
			)
		);
		const linkedChats = await each(file.linkedChats, chatSchema, async (chat) => {
			const contactId = chat.contactId && known.has(chat.contactId) ? chat.contactId : null;
			const link = contactId
				? { contactId, confirmed: chat.confirmed, onContact: chat.onContact }
				: {};
			const [here] = await tx
				.select()
				.from(channelIdentity)
				.where(
					and(
						eq(channelIdentity.ownerId, ownerId),
						eq(channelIdentity.channel, chat.channel),
						eq(channelIdentity.normalised, chat.normalised)
					)
				);
			if (!here) {
				const rows = await tx
					.insert(channelIdentity)
					.values({ ...chat, ...link, contactId, ownerId })
					.onConflictDoNothing()
					.returning({ id: channelIdentity.id });
				return rows.length > 0;
			}
			// A link made here stays, and one you removed here is not made again.
			if (here.contactId || (contactId && here.rejected.includes(contactId))) return false;
			await tx
				.update(channelIdentity)
				.set({ ...link, rejected: [...new Set([...here.rejected, ...chat.rejected])] })
				.where(and(eq(channelIdentity.ownerId, ownerId), eq(channelIdentity.id, here.id)));
			return !!contactId;
		});

		const rules = await each(
			file.rules,
			ruleSchema.transform((rule, ctx) => {
				const read = parseAutomationYaml(rule.yaml);
				if (read.ok) return { ...rule, config: read.config };
				ctx.addIssue({ code: 'custom', message: read.error });
				return z.NEVER;
			}),
			async ({ config, ...rule }) => {
				const rows = await tx
					.insert(automationRule)
					.values({
						...rule,
						ownerId,
						name: config.name,
						triggerKinds: [...new Set(triggersOf(config).map((t) => t.kind))],
						enabled: false
					})
					.onConflictDoNothing()
					.returning({ id: automationRule.id });
				return rows.length > 0;
			}
		);
		const providers = await each(file.providers, providerSchema, async (provider) => {
			const rows = await tx
				.insert(modelProvider)
				.values({ ...provider, ownerId, allowExternalPrivateData: false })
				.onConflictDoNothing()
				.returning({ id: modelProvider.id });
			return rows.length > 0;
		});
		const agents = await each(file.agents, agentSchema, async (agent) => {
			const rows = await tx
				.insert(localAgent)
				.values({ ...agent, ownerId })
				.onConflictDoNothing()
				.returning({ id: localAgent.id });
			return rows.length > 0;
		});

		for (const channel of file.channelsOff) {
			await tx
				.insert(channelSetting)
				.values({ ownerId, channel, enabled: false })
				.onConflictDoUpdate({
					target: [channelSetting.ownerId, channelSetting.channel],
					set: { enabled: false, updatedAt: sql`now()` }
				});
		}
		return { people, tasks, linkedChats, rules, providers, agents };
	});

	await saveGeneral(db, ownerId, chosen(file.general));
	return restored;
}

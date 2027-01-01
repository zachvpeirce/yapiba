/**
 * Executes a configured Local Agent (Prompt via OpenAI SDK or Decision via /v1/systemone)
 * with strictly scoped, prompt-injection-isolated augmented data from Yapiba.
 *
 * Hard invariant: this file never imports outbox, schedule, or Beeper send code.
 */
import OpenAI from 'openai';
import { z } from 'zod';
import { renderTemplate } from '../../automations/expressions.ts';
import { sourceLines, type MessageRef } from '../../automations/runs.ts';
import { displayName } from '../../contact.ts';
import { dayKey, isClosed, unarchived } from '../../rules.ts';
import { zonedFormat } from '../../general.ts';
import { describeTiers } from '../../tiers.ts';
import type { Person, Task } from '../../types.ts';
import { audit } from '../audit.ts';
import { modelState, type ChatMessage } from '../classify/state.ts';
import { render as renderModelState } from '../classify/systemone.ts';
import type { Db } from '../db/index.ts';
import type { DecisionQuestionDef, LocalAgentOutputField } from '../db/schema.ts';
import { NOTICE, outsiderName, untrusted } from '../mcp/untrusted.ts';
import { chat as loadChat, sinceYourReply } from '../messages.ts';
import { load as loadRecords } from '../records.ts';
import { loadTiers } from '../tiers.ts';
import { askDecisionModel, DECISION_PRESETS, type DecisionPreset } from './decision.ts';
import { decryptProviderKey, getProviderRow, resolveNetworkZone } from './providers.ts';
import {
	getLocalAgentBySlugOrId,
	LocalAgentError,
	PRIVATE_TEXT_SCOPES,
	type LocalAgentView
} from './store.ts';

export type AgentInvocationTarget = {
	personId?: string;
	conversationId?: string;
	taskId?: string;
	/** Additional step inputs or prior step outputs available to Mustache templates. */
	input?: Record<string, unknown>;
	steps?: Record<string, unknown>;
	/** Optional prompt override from an automation step. */
	promptOverride?: string;
	/** Optional decision preset/question overrides from a `decision.ask` step. */
	decisionPreset?: DecisionPreset;
	decisionQuestions?: Record<string, DecisionQuestionDef>;
};

export type AugmentedBundle = {
	person?: Record<string, unknown>;
	conversation?: Record<string, unknown>;
	messages: { from: string; at: string; text?: string; attachments?: string[] }[];
	tasks: { id: string; type: string; priority: string; status: string; title: string }[];
	/** The messages whose text is in `messages`, in the same order. */
	read: { conversationId: string; id: string; at: Date; deleted: boolean }[];
	/** Finished or declined this week, so an agent does not suggest the same thing again. */
	recentlyClosed: { title: string }[];
	renderedMessages: string;
	renderedState: string;
	hasUntrustedText: boolean;
};

export type LocalAgentRunResult = {
	agentId: string;
	agentSlug: string;
	agentName: string;
	kind: 'prompt' | 'decision';
	model: string;
	durationMs: number;
	/** For prompt agents: `{ text, ...parsedJson }`. For decision agents: probabilities map. */
	output: Record<string, unknown>;
	rawText?: string;
	/** What it was given to read, oldest first. */
	read?: AugmentedBundle['read'];
	/** The messages its `source` answer names, when each is one it was shown with its words. */
	source?: MessageRef[];
	usage?: { promptTokens?: number; completionTokens?: number };
};

const UNANSWERED_MOST = 100;

/** Builds a Zod object schema from a Local Agent's declared output fields. */
function buildOutputZod(
	fields: LocalAgentOutputField[]
): z.ZodObject<Record<string, z.ZodTypeAny>> {
	const shape: Record<string, z.ZodTypeAny> = {};
	for (const f of fields) {
		let base: z.ZodTypeAny;
		if (f.type === 'number') base = z.number();
		else if (f.type === 'boolean') base = z.boolean();
		else if (f.type === 'enum' && f.values?.length)
			base = z.enum(f.values as [string, ...string[]]);
		else base = z.string();
		if (f.description) base = base.describe(f.description);
		shape[f.name] = f.required === false ? base.optional() : base;
	}
	return z.object(shape);
}

/** "2026-12-17 14:05", in the home time zone. */
const stamp = (at: Date | string) => STAMP().format(new Date(at)).replace(',', '');
const STAMP = zonedFormat('en-CA', {
	dateStyle: 'short',
	timeStyle: 'short',
	hourCycle: 'h23'
});
const WEEKDAY = zonedFormat('en-US', { weekday: 'long' });
/** "Thursday, 2026-12-17", so a model can work out "by Friday". */
const todayLine = (now: Date) => `${WEEKDAY().format(now)}, ${dayKey(now)}`;

/** Gathers scoped, prompt-injection-isolated context for a Local Agent invocation. */
export async function buildAugmentedBundle(
	db: Db,
	ownerId: string,
	agent: LocalAgentView,
	target: Pick<AgentInvocationTarget, 'personId' | 'conversationId' | 'taskId'>,
	now = new Date()
): Promise<AugmentedBundle> {
	const has = (scope: string) => agent.scopes.includes(scope as never);
	const cfg = agent.contextConfig;
	const { people, tasks } = await loadRecords(db, ownerId);

	let person: Person | undefined = target.personId
		? people.find((p) => p.id === target.personId && !p.archivedAt)
		: undefined;

	let conversationMeta: Record<string, unknown> | undefined;
	const messageRows: { from: string; at: string; text?: string; attachments?: string[] }[] = [];
	const read: AugmentedBundle['read'] = [];
	const chatMessagesForState: ChatMessage[] = [];
	let chatChannel = '';
	let hasUntrustedText = false;

	if (cfg.includeMessages && (has('messages:meta') || has('messages:read'))) {
		if (target.conversationId || target.personId) {
			const page = await loadChat(db, ownerId, {
				conversation: target.conversationId,
				person: target.conversationId ? undefined : target.personId,
				// Everything since your last reply, however many that is, up to a sensible size.
				limit: Math.max(
					1,
					cfg.messagesLimit,
					target.conversationId
						? Math.min(UNANSWERED_MOST, await sinceYourReply(db, ownerId, target.conversationId))
						: 0
				)
			});
			const conv =
				(target.conversationId
					? page.conversations.find((c) => c.id === target.conversationId)
					: page.conversations.find((c) => c.kind === 'direct')) ?? page.conversations[0];
			if (conv) {
				chatChannel = conv.channel;
				if (!person && conv.participantIds.length === 1) {
					person = people.find((p) => p.id === conv.participantIds[0] && !p.archivedAt);
				}
				conversationMeta = {
					id: conv.id,
					channel: conv.channel,
					kind: conv.kind,
					...(conv.title && { title: outsiderName(conv.title, 200) }),
					unread: !!conv.unread,
					unanswered: !!conv.unanswered,
					...(conv.soon && { soon: conv.soon }),
					...(conv.automated && { automated: true })
				};
				if (conv.title) hasUntrustedText = true;
			}
			const canReadText = has('messages:read');
			const nameMap = new Map(people.map((p) => [p.id, displayName(p)]));
			for (const m of page.messages) {
				const from =
					m.senderId === 'me'
						? 'Me'
						: (nameMap.get(m.senderId) ??
							(m.senderName ? outsiderName(m.senderName, 80) : 'Unknown'));
				const safeText = canReadText && !m.deleted ? untrusted(m.text, 1200) : undefined;
				if (safeText) hasUntrustedText = true;
				if (canReadText) {
					read.push({
						conversationId: m.conversationId,
						id: m.id,
						at: m.at,
						deleted: !!m.deleted
					});
				}
				messageRows.push({
					from,
					at: m.at.toISOString(),
					...(safeText !== undefined && { text: safeText }),
					...(m.attachments?.length && { attachments: m.attachments.map((a) => a.type) })
				});
				if (canReadText && !m.deleted) {
					chatMessagesForState.push({
						at: m.at,
						fromMe: m.senderId === 'me',
						text: m.text,
						reaction: m.reaction,
						attachments: m.attachments
					});
				}
			}
		}
	}

	let personView: Record<string, unknown> | undefined;
	if (person && cfg.includeProfile && has('people:read')) {
		const fullName = displayName(person);
		personView = {
			id: person.id,
			name: fullName,
			firstName: person.name.given || fullName,
			tier: person.tier,
			labels: person.labels,
			channels: [...new Set(person.identities.map((i) => i.channel))],
			organizations: person.organizations,
			...(person.birthday && { birthday: person.birthday }),
			...(person.doNotContact && { doNotContact: true })
		};
		if (cfg.includeNotes && has('people:notes')) {
			personView.about = person.about;
			if (person.googleNote) personView.googleNote = person.googleNote;
			personView.notes = person.notes
				.slice(0, cfg.notesLimit)
				.map((n) => ({ at: dayKey(n.at), text: n.text }));
		}
	}

	let taskViews: { id: string; type: string; priority: string; status: string; title: string }[] =
		[];
	if (cfg.includeTasks && has('tasks:read')) {
		const openTasks: Task[] = unarchived(tasks, people).filter(
			(t) =>
				!isClosed(t) &&
				((person && t.personId === person.id) || (target.taskId && t.id === target.taskId))
		);
		taskViews = openTasks.slice(0, 15).map((t) => ({
			id: t.id,
			type: t.type,
			priority: t.priority,
			status: t.status,
			title: t.title
		}));
	}

	const weekAgo = now.getTime() - 7 * 86_400_000;
	const recentlyClosed =
		cfg.includeTasks && has('tasks:read')
			? tasks
					.filter(
						(t) =>
							isClosed(t) &&
							(t.statusChangedAt?.getTime() ?? 0) >= weekAgo &&
							((person && t.personId === person.id) ||
								(target.conversationId && t.conversationId === target.conversationId))
					)
					.slice(-10)
					.map((t) => ({ title: t.title }))
			: [];

	const renderedMessages = messageRows.length
		? messageRows
				// Numbered, so an answer can say which line it relied on.
				.map(
					(m, i) =>
						`#${i + 1} [${stamp(m.at)}] ${m.from}: ${m.text ?? '(text scope off)'}${m.attachments?.length ? ` [attachments: ${m.attachments.join(', ')}]` : ''}`
				)
				.join('\n')
		: 'No recent messages loaded.';

	// Build a ModelState rendering for decision models (or rich fallback text if no incoming burst).
	let renderedState = '';
	if (cfg.includeHistoryStats && chatChannel && chatMessagesForState.length) {
		const st = modelState(
			{
				channel: chatChannel,
				messages: chatMessagesForState,
				contact:
					person && has('people:read')
						? {
								...person,
								about: has('people:notes') ? person.about : '',
								googleNote: has('people:notes') ? person.googleNote : undefined,
								notes: has('people:notes') ? person.notes : []
							}
						: undefined
			},
			now
		);
		if (st) renderedState = renderModelState(st);
	}
	if (!renderedState) {
		const sections: string[] = [];
		if (personView) {
			sections.push(`CONTACT\nName: ${personView.name}\nTier: ${personView.tier}`);
			if (personView.about) sections.push(`About: ${String(personView.about)}`);
		}
		if (messageRows.length) sections.push(`RECENT MESSAGES\n${renderedMessages}`);
		if (taskViews.length) {
			sections.push(
				`OPEN TASKS\n${taskViews.map((t) => `- [${t.priority}] ${t.title} (${t.type})`).join('\n')}`
			);
		}
		renderedState = sections.join('\n\n') || 'No context available.';
	}

	return {
		person: personView,
		conversation: conversationMeta,
		messages: messageRows,
		read,
		tasks: taskViews,
		recentlyClosed,
		renderedMessages,
		renderedState,
		hasUntrustedText
	};
}

/** Runs a Local Agent (by slug or id) against the given target, enforcing scopes and privacy guards. */
export async function runLocalAgent(
	db: Db,
	ownerId: string,
	slugOrId: string,
	target: AgentInvocationTarget,
	options: { fetchImpl?: typeof fetch; now?: Date } = {}
): Promise<LocalAgentRunResult> {
	const agent = await getLocalAgentBySlugOrId(db, ownerId, slugOrId);
	if (!agent) throw new LocalAgentError(`Local agent "${slugOrId}" not found.`);
	if (!agent.enabled) throw new LocalAgentError(`Local agent "${agent.name}" is switched off.`);

	const provider = await getProviderRow(db, ownerId, agent.providerId);
	if (!provider) throw new LocalAgentError(`Model endpoint for "${agent.name}" was not found.`);
	if (!provider.enabled)
		throw new LocalAgentError(`Model endpoint "${provider.name}" is switched off.`);

	const network = await resolveNetworkZone(provider.baseUrl);
	const usesPrivateText = agent.scopes.some((s) => PRIVATE_TEXT_SCOPES.includes(s));
	if (network === 'external' && usesPrivateText && !provider.allowExternalPrivateData) {
		throw new LocalAgentError(
			`Blocked by privacy guard: "${provider.name}" is an external endpoint. Enable "Allow private text externally" on that endpoint in Settings → Agents, or remove message/note scopes from "${agent.name}".`
		);
	}

	const apiKey = decryptProviderKey(provider);
	const model = agent.model || provider.defaultModel;
	const bundle = await buildAugmentedBundle(db, ownerId, agent, target, options.now ?? new Date());
	const started = performance.now();

	const now = options.now ?? new Date();
	const templateView: Record<string, unknown> = {
		person: bundle.person ?? {},
		conversation: bundle.conversation ?? {},
		messages: bundle.messages,
		tasks: bundle.tasks,
		recentlyClosed: bundle.recentlyClosed,
		today: todayLine(now),
		augmented: {
			messages: bundle.renderedMessages,
			state: bundle.renderedState,
			tiers: describeTiers(await loadTiers(db, ownerId))
		},
		input: target.input ?? {},
		steps: target.steps ?? {}
	};

	const principal = {
		kind: 'agent' as const,
		id: agent.id,
		name: `local:${agent.slug}`,
		ownerId,
		scopes: agent.scopes
	};

	try {
		if (agent.kind === 'decision' || target.decisionPreset || target.decisionQuestions) {
			const hasCustomAgentQuestions =
				agent.decisionQuestions && Object.keys(agent.decisionQuestions).length > 0;
			const presetKey = (target.decisionPreset ?? agent.decisionPreset ?? undefined) as
				DecisionPreset | undefined;
			const questions =
				(target.decisionQuestions && Object.keys(target.decisionQuestions).length > 0
					? target.decisionQuestions
					: undefined) ??
				(hasCustomAgentQuestions ? agent.decisionQuestions! : undefined) ??
				(presetKey ? DECISION_PRESETS[presetKey] : undefined);

			if (!questions || !Object.keys(questions).length) {
				throw new LocalAgentError(
					`Decision agent "${agent.name}" has no questions configured. Add at least one question in Settings → Agents.`
				);
			}

			const customState =
				target.promptOverride || agent.userPromptTemplate.trim()
					? renderTemplate(target.promptOverride || agent.userPromptTemplate, templateView)
					: bundle.renderedState;

			const res = await askDecisionModel({
				kind: provider.kind,
				baseUrl: provider.baseUrl,
				apiKey,
				model: model || undefined,
				state: customState,
				questions,
				fetchImpl: options.fetchImpl
			});

			await audit(db, {
				who: principal,
				action: 'local_agent.decision',
				target: target.conversationId ?? target.personId,
				result: 'ok',
				detail: { durationMs: res.durationMs, external: network === 'external' }
			});

			return {
				agentId: agent.id,
				agentSlug: agent.slug,
				agentName: agent.name,
				kind: 'decision',
				model: model || provider.kind,
				durationMs: res.durationMs,
				output: res.output,
				...(bundle.read.length && { read: bundle.read })
			};
		}

		// Prompt mode via official OpenAI SDK.
		if (provider.kind !== 'openai-chat') {
			throw new LocalAgentError(
				`"${agent.name}" is a prompt agent, so it needs an OpenAI-compatible chat endpoint (not a /v1/systemone decision endpoint).`
			);
		}
		if (!model) {
			throw new LocalAgentError(`Set a model name on "${agent.name}" or "${provider.name}".`);
		}

		const base = provider.baseUrl.replace(/\/+$/, '');
		const client = new OpenAI({
			baseURL: base.endsWith('/v1') ? base : `${base}/v1`,
			apiKey: apiKey || 'not-needed-local',
			timeout: 90_000,
			maxRetries: 1,
			...(options.fetchImpl && { fetch: options.fetchImpl })
		});

		const userTemplate =
			target.promptOverride ||
			agent.userPromptTemplate ||
			'Here is the context:\n\n{{augmented.state}}';
		const renderedUser = renderTemplate(userTemplate, templateView);

		const systemParts: string[] = [];
		if (agent.systemPrompt.trim()) systemParts.push(agent.systemPrompt.trim());
		if (bundle.hasUntrustedText) systemParts.push(NOTICE);

		const hasSchema = agent.outputMode === 'json' && !!agent.outputSchema?.length;
		const outputZod = hasSchema ? buildOutputZod(agent.outputSchema!) : null;
		if (agent.outputMode === 'json') {
			systemParts.push(
				outputZod
					? `Respond with a single valid JSON object matching this schema: ${JSON.stringify(z.toJSONSchema(outputZod, { target: 'draft-7' }))}`
					: 'Respond with a single valid JSON object and nothing else.'
			);
		}

		const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
			...(systemParts.length
				? [{ role: 'system' as const, content: systemParts.join('\n\n') }]
				: []),
			{ role: 'user' as const, content: renderedUser }
		];

		const req: OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming = {
			model,
			messages,
			...(agent.temperature !== null && { temperature: agent.temperature }),
			...(agent.maxTokens !== null && { max_tokens: agent.maxTokens })
		};

		if (outputZod) {
			req.response_format = {
				type: 'json_schema',
				json_schema: {
					name: agent.slug.replace(/[^a-zA-Z0-9_-]/g, '_'),
					strict: false,
					schema: z.toJSONSchema(outputZod, { target: 'draft-7' }) as Record<string, unknown>
				}
			};
		} else if (agent.outputMode === 'json') {
			req.response_format = { type: 'json_object' };
		}

		let completion: OpenAI.Chat.Completions.ChatCompletion;
		try {
			completion = await client.chat.completions.create(req);
		} catch (err) {
			// Many local OpenAI-compatible servers reject response_format; retry once without it.
			if (req.response_format) {
				const retryReq = { ...req };
				delete retryReq.response_format;
				completion = await client.chat.completions.create(retryReq);
			} else {
				throw err;
			}
		}

		const durationMs = Math.round(performance.now() - started);
		const rawText = (completion.choices[0]?.message?.content ?? '').trim();
		let output: Record<string, unknown> = { text: rawText };

		if (agent.outputMode === 'json') {
			const jsonChunk = rawText.match(/\{[\s\S]*\}/)?.[0];
			if (!jsonChunk) throw new LocalAgentError('Local agent did not return valid JSON.');
			const parsed = JSON.parse(jsonChunk);
			// A bad or missing `source` costs the quote, not the run.
			const lenient =
				outputZod && 'source' in outputZod.shape
					? outputZod.extend({ source: z.unknown().optional() })
					: outputZod;
			const validated = lenient ? lenient.parse(parsed) : parsed;
			output = { text: rawText, ...(typeof validated === 'object' && validated ? validated : {}) };
		}

		// Only if the numbered lines were in what it was sent: otherwise a number is a guess.
		const named = renderedUser.includes(bundle.renderedMessages)
			? sourceLines(output.source, bundle.read.length)
			: undefined;
		const source = named?.map((n) => bundle.read[n - 1]);

		await audit(db, {
			who: principal,
			action: 'local_agent.prompt',
			target: target.conversationId ?? target.personId,
			result: 'ok',
			detail: {
				durationMs,
				external: network === 'external',
				...(completion.usage?.prompt_tokens !== undefined && {
					promptTokens: completion.usage.prompt_tokens
				}),
				...(completion.usage?.completion_tokens !== undefined && {
					completionTokens: completion.usage.completion_tokens
				})
			}
		});

		return {
			agentId: agent.id,
			agentSlug: agent.slug,
			agentName: agent.name,
			kind: 'prompt',
			model,
			durationMs,
			output,
			rawText,
			...(bundle.read.length && { read: bundle.read }),
			...(source &&
				!source.some((m) => m.deleted) && {
					source: source.map(({ conversationId, id }) => ({ conversationId, id }))
				}),
			usage: completion.usage
				? {
						promptTokens: completion.usage.prompt_tokens,
						completionTokens: completion.usage.completion_tokens
					}
				: undefined
		};
	} catch (err) {
		await audit(db, {
			who: principal,
			action: `local_agent.${agent.kind}`,
			target: target.conversationId ?? target.personId,
			result: 'failed',
			detail: { durationMs: Math.round(performance.now() - started) }
		});
		if (err instanceof LocalAgentError) throw err;
		throw new LocalAgentError(
			err instanceof Error ? err.message : 'Local agent invocation failed.'
		);
	}
}

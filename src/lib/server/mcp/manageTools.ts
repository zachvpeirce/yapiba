/**
 * Local agents, everyday settings and rule run history over MCP. Same shape as `tools.ts`: plain
 * functions that check their own scope. What can be changed is fixed by the strict schemas in
 * `local-agents/changes.ts` and `settingsChange.ts`; anything else in the input is refused.
 */
import { z } from 'zod';
import { hasScope, type Principal } from '../access.ts';
import { audit } from '../audit.ts';
import { announce } from '../feed.ts';
import { reloadAutomationSchedule } from '../automations/scheduler.ts';
import { listRuns } from '../automations/store.ts';
import type { Db } from '../db/index.ts';
import {
	agentChangeSchema,
	applyAgentChange,
	checkAgentChange,
	editableShape,
	newShape,
	usableEndpoints,
	type AgentChange
} from '../local-agents/changes.ts';
import {
	getLocalAgent,
	listLocalAgents,
	LocalAgentError,
	type LocalAgentView
} from '../local-agents/store.ts';
import { Declined, propose, type ProposalInput } from '../proposals.ts';
import {
	applySettingsChange,
	checkSettingsChange,
	readSettings,
	SettingsError,
	settingsShape
} from '../settingsChange.ts';
import { TierError } from '../tiers.ts';
import { Denied, need } from './scope.ts';
import { outsiderName, untrusted } from './untrusted.ts';

const id = z.string().min(1).max(100);
const why = z.string().max(1000).default('');
const key = z.string().min(1).max(100).optional();
const nameOf = (who: Principal) => (who.kind === 'agent' ? who.name : 'Owner');

/** Refusals in our own words come back to the agent; anything else is not told. */
const refusal = (err: unknown) => {
	if (
		err instanceof LocalAgentError ||
		err instanceof SettingsError ||
		err instanceof TierError ||
		err instanceof Declined
	)
		return err.message;
	throw err;
};

async function ask(db: Db, who: Principal, input: ProposalInput) {
	const { id, added } = await propose(db, who.ownerId, input);
	announce();
	return {
		proposed: true as const,
		id,
		...(!added && { duplicate: true }),
		next: 'The user has to tap Apply on the board. Nothing has changed yet.'
	};
}

// ---- local agents

function agentView(a: LocalAgentView) {
	return {
		id: a.id,
		slug: a.slug,
		name: a.name,
		description: a.description,
		kind: a.kind,
		enabled: a.enabled,
		endpointId: a.providerId,
		model: a.model,
		scopes: a.scopes,
		systemPrompt: a.systemPrompt,
		userPromptTemplate: a.userPromptTemplate,
		outputMode: a.outputMode,
		outputSchema: a.outputSchema,
		decisionQuestions: a.decisionQuestions,
		temperature: a.temperature,
		maxTokens: a.maxTokens,
		notesLimit: a.contextConfig.notesLimit,
		messagesLimit: a.contextConfig.messagesLimit
	};
}

export async function listLocalAgentsTool(db: Db, who: Principal, _input: unknown) {
	need(who, 'agents:read');
	const agents = await listLocalAgents(db, who.ownerId);
	return {
		agents: agents.map(({ id, slug, name, description, kind, enabled }) => ({
			id,
			slug,
			name,
			description,
			kind,
			enabled
		})),
		endpoints: await usableEndpoints(db, who.ownerId)
	};
}

export async function getLocalAgentTool(db: Db, who: Principal, input: unknown) {
	need(who, 'agents:read');
	const q = z.object({ id }).parse(input);
	const found = await getLocalAgent(db, who.ownerId, q.id);
	return found ? { found: true as const, ...agentView(found) } : { found: false as const };
}

/** A new agent may read nothing its maker may not. */
function withinReach(who: Principal, change: AgentChange) {
	for (const scope of change.set.scopes ?? []) need(who, scope);
}

const createInput = z.strictObject({ ...editableShape, ...newShape });
const updateInput = z.strictObject({ id, ...editableShape });
const proposeAgentInput = z.strictObject({
	agentId: id.optional(),
	...editableShape,
	...newShape,
	reason: why,
	key
});

export async function proposeLocalAgentTool(db: Db, who: Principal, input: unknown) {
	need(who, 'agents:propose');
	const { agentId, reason, key, ...set } = proposeAgentInput.parse(input);
	const change = agentChangeSchema.parse({ agentId, set });
	withinReach(who, change);
	try {
		const current = await checkAgentChange(db, who.ownerId, change);
		return await ask(db, who, {
			kind: 'local-agent',
			by: nameOf(who),
			agentName: current?.name ?? set.name!,
			change,
			reason,
			key
		});
	} catch (err) {
		return { proposed: false as const, why: refusal(err) };
	}
}

async function writeAgent(db: Db, who: Principal, change: AgentChange) {
	const { agent, changed } = await applyAgentChange(db, who.ownerId, change, nameOf(who));
	await audit(db, {
		who,
		action: change.agentId ? 'local_agent.update' : 'local_agent.create',
		target: agent.id,
		result: 'ok',
		detail: { by: nameOf(who), name: agent.name, changed: changed.join(', ') }
	});
	return agentView(agent);
}

export async function createLocalAgentTool(db: Db, who: Principal, input: unknown) {
	need(who, 'agents:write');
	const change = agentChangeSchema.parse({ set: createInput.parse(input) });
	withinReach(who, change);
	try {
		return { created: true as const, agent: await writeAgent(db, who, change) };
	} catch (err) {
		return { created: false as const, why: refusal(err) };
	}
}

export async function updateLocalAgentTool(db: Db, who: Principal, input: unknown) {
	need(who, 'agents:write');
	const { id: agentId, ...set } = updateInput.parse(input);
	const change = agentChangeSchema.parse({ agentId, set });
	// New instructions decide where what an agent reads ends up, so rewriting one takes every
	// data scope it holds. Otherwise its prompt could hand the writer what it may not read.
	const target = await getLocalAgent(db, who.ownerId, agentId);
	const beyond = target?.scopes.find((s) => !hasScope(who, s));
	if (beyond) throw new Denied(beyond);
	try {
		return { updated: true as const, agent: await writeAgent(db, who, change) };
	} catch (err) {
		return { updated: false as const, why: refusal(err) };
	}
}

// ---- settings

export async function getSettingsTool(db: Db, who: Principal, _input: unknown) {
	need(who, 'settings:read');
	return readSettings(db, who.ownerId);
}

const proposeSettingsInput = z.strictObject({ ...settingsShape, reason: why, key });

export async function proposeSettingsTool(db: Db, who: Principal, input: unknown) {
	need(who, 'settings:propose');
	const { reason, key, ...change } = proposeSettingsInput.parse(input);
	try {
		await checkSettingsChange(db, who.ownerId, change);
		return await ask(db, who, { kind: 'settings', by: nameOf(who), change, reason, key });
	} catch (err) {
		return { proposed: false as const, why: refusal(err) };
	}
}

const updateSettingsInput = z.strictObject(settingsShape);

export async function updateSettingsTool(db: Db, who: Principal, input: unknown) {
	need(who, 'settings:write');
	const change = updateSettingsInput.parse(input);
	try {
		const { changed, reschedule } = await applySettingsChange(db, who.ownerId, change);
		await audit(db, {
			who,
			action: 'settings.update',
			result: 'ok',
			detail: { by: nameOf(who), changed: changed.join(', ') }
		});
		if (reschedule) await reloadAutomationSchedule();
		announce();
		return { updated: true as const, changed };
	} catch (err) {
		return { updated: false as const, why: refusal(err) };
	}
}

// ---- rule run history

const runsInput = z.object({ ruleId: id, limit: z.number().int().min(1).max(50).default(20) });

export async function listRuleRunsTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:read');
	const q = runsInput.parse(input);
	const runs = await listRuns(db, who.ownerId, q.ruleId, q.limit);
	// A run's words can repeat a message, a note or a model's answer to one.
	const words = hasScope(who, 'messages:read') && hasScope(who, 'people:notes');
	const named = (kind: string) =>
		hasScope(who, kind === 'conversation' ? 'messages:meta' : 'people:read') &&
		(kind !== 'task' || hasScope(who, 'tasks:read'));
	return {
		runs: runs.map((r) => ({
			id: r.id,
			trigger: r.triggerKind,
			status: r.status,
			dryRun: r.dryRun,
			startedAt: r.startedAt.toISOString(),
			finishedAt: r.finishedAt?.toISOString(),
			targetKind: r.targetKind,
			...(r.targetLabel && named(r.targetKind) && { target: outsiderName(r.targetLabel, 120) }),
			steps: r.stepsTrace.map((s) => ({
				action: s.action,
				status: s.status,
				durationMs: s.durationMs,
				...(words && s.summary && { summary: untrusted(s.summary, 300) }),
				...(words && s.error && { error: untrusted(s.error, 300) })
			})),
			...(words && r.error && { error: untrusted(r.error, 300) })
		}))
	};
}

export const MANAGE_TOOLS = {
	list_local_agents: {
		scope: 'agents:read',
		about:
			'Local agents, and the endpoints (ids, names, models) a new one may use. Never an address or key.',
		input: z.object({}),
		run: listLocalAgentsTool
	},
	get_local_agent: {
		scope: 'agents:read',
		about: 'One local agent: prompts, output, decision questions, limits and read scopes.',
		input: z.object({ id }),
		run: getLocalAgentTool
	},
	propose_local_agent: {
		scope: 'agents:propose',
		write: true,
		about:
			'Suggest a new local agent, or a change to one (give agentId). The user sees a before and after and taps Apply.',
		input: proposeAgentInput,
		run: proposeLocalAgentTool
	},
	create_local_agent: {
		scope: 'agents:write',
		write: true,
		about:
			'Create a local agent on an endpoint and model already set up, with no more read scopes than you hold.',
		input: createInput,
		run: createLocalAgentTool
	},
	update_local_agent: {
		scope: 'agents:write',
		write: true,
		about:
			'Change a local agent’s name, prompts, output, questions, limits or switch. You must hold every read scope it has.',
		input: updateInput,
		run: updateLocalAgentTool
	},
	get_settings: {
		scope: 'settings:read',
		about: 'Tiers, notification preferences by device, and general preferences.',
		input: z.object({}),
		run: getSettingsTool
	},
	propose_settings: {
		scope: 'settings:propose',
		write: true,
		about:
			'Suggest a change to tiers, notification or general preferences. The user sees a before and after and taps Apply.',
		input: proposeSettingsInput,
		run: proposeSettingsTool
	},
	update_settings: {
		scope: 'settings:write',
		write: true,
		about:
			'Change tiers, notification or general preferences directly. tiers is the whole list; moves says where removed or renamed tiers’ people go.',
		input: updateSettingsInput,
		run: updateSettingsTool
	},
	list_rule_runs: {
		scope: 'rules:read',
		about: 'The last runs of one rule: when, on what, and how each step ended.',
		input: runsInput,
		run: listRuleRunsTool
	}
} as const;

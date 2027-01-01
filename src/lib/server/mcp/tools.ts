/**
 * What an agent may read, propose, write, or send, as plain functions: `(db, principal, input)`.
 * Each tool checks the principal's scope itself before acting.
 */
import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { parseAutomationYaml } from '../../automations/index.ts';
import { displayName, emptyContact, splitName, type Labelled } from '../../contact.ts';
import { e164 } from '../../handles.ts';
import { currentStatus, morningOf, snoozeTime, unarchived } from '../../rules.ts';
import type { Person, Task } from '../../types.ts';
import { findTier, tierNames } from '../../tiers.ts';
import { loadTiers } from '../tiers.ts';
import { assigneeExists } from '../agents.ts';
import { hasScope, SCOPES, type Principal, type Scope } from '../access.ts';
import { executeRuleSweep } from '../automations/executor.ts';
import { reloadAutomationSchedule } from '../automations/scheduler.ts';
import { createRule, listRules, removeRule, RuleError, updateRule } from '../automations/store.ts';
import { readSoon } from '../beeper/connection.ts';
import type { BeeperSender } from '../beeper/send.ts';
import { readProblem } from '../beeper/health.ts';
import { channelStates } from '../channels.ts';
import type { Db } from '../db/index.ts';
import { channelIdentity, conversation } from '../db/schema.ts';
import { saveDraft } from '../drafts.ts';
import { announce } from '../feed.ts';
import { syncSoon } from '../google/connection.ts';
import { chat, inbox, PAGE } from '../messages.ts';
import {
	cancel,
	ensureAutomatedRecipientAllowed,
	reactTo,
	Refused,
	scheduleMessage,
	senderFor,
	sendMessage
} from '../outbox.ts';
import { Declined, propose } from '../proposals.ts';
import { load, save } from '../records.ts';
import { MANAGE_TOOLS } from './manageTools.ts';
import { Denied, need } from './scope.ts';
import { NOTICE, outsiderName, untrusted } from './untrusted.ts';

export { Denied };

const isDev = () => process.env.NODE_ENV !== 'production';

const id = z.string().min(1).max(200);
const recordId = z.string().min(1).max(100);
const limit = z.number().int().min(1).max(PAGE).default(20);
const iso = (d?: Date) => d?.toISOString();
// A string, not a Date: a Date cannot be written in the tool's JSON schema.
/** `rank` is only there while paging through a search, which is ordered by it. */
const cursor = z
	.object({ at: z.iso.datetime(), id, rank: z.number().int().min(0).max(9).optional() })
	.optional();
const since = (c: Cursor | undefined) => c && { ...c, at: new Date(c.at) };
type Cursor = { at: string; id: string; rank?: number };
const next = (
	more: boolean,
	last?: { at?: Date; id: string; rank?: number }
): Cursor | undefined => (more && last?.at ? { ...last, at: last.at.toISOString() } : undefined);

const key = z.string().min(1).max(100).optional();
const why = z.string().max(1000).default('');

function asked(who: Principal) {
	return who.kind === 'agent' ? who.name : 'Owner';
}

function deterministicId(prefix: string, who: Principal, k: string) {
	const digest = createHash('sha256')
		.update(`${who.kind}:${who.id}:${k}`)
		.digest('hex')
		.slice(0, 24);
	return `${prefix}-${digest}`;
}

// ---- who am I

export const whoami = (_db: Db, who: Principal) => ({
	kind: who.kind,
	name: who.kind === 'agent' ? who.name : 'owner',
	scopes: SCOPES.filter((scope) => hasScope(who, scope))
});

// ---- people (read & direct CRUD)

const searchPeople = z.object({
	query: z.string().max(200).default(''),
	tier: z.string().max(40).optional(),
	limit
});

/** The owner's settings, having checked that any tier the agent named is one of them. */
async function tiersFor(db: Db, ownerId: string, named?: string) {
	const settings = await loadTiers(db, ownerId);
	if (named !== undefined && !findTier(settings, named)) {
		throw new Error(`There is no tier called that. Tiers are: ${tierNames(settings).join(', ')}.`);
	}
	return settings;
}

function channelsOf(p: Person) {
	return [...new Set(p.identities.map((i) => i.channel))];
}

function summary(p: Person) {
	return {
		id: p.id,
		name: displayName(p),
		tier: p.tier,
		channels: channelsOf(p),
		...(p.birthday && { birthday: p.birthday }),
		...(p.doNotContact && { doNotContact: true }),
		...(p.noReplies && { noReplies: true }),
		...(p.keepInTouchDays !== undefined && { keepInTouchDays: p.keepInTouchDays })
	};
}

export async function searchPeopleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:read');
	const { query, tier, limit } = searchPeople.parse(input);
	const q = query.trim().toLowerCase();
	await tiersFor(db, who.ownerId, tier);
	const { people } = await load(db, who.ownerId);
	const found = people
		.filter((p) => !p.archivedAt && (!tier || p.tier === tier))
		.filter(
			(p) =>
				!q ||
				[displayName(p), p.nickname, ...p.organizations.map((o) => o.name), ...p.labels].some((s) =>
					s?.toLowerCase().includes(q)
				)
		);
	return { people: found.slice(0, limit).map(summary), more: found.length > limit };
}

const byId = z.object({ id });

export async function getPersonTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:read');
	const { id } = byId.parse(input);
	const { people } = await load(db, who.ownerId);
	const p = people.find((x) => x.id === id && !x.archivedAt);
	if (!p) return { found: false as const };
	const notes = hasScope(who, 'people:notes');
	return {
		found: true as const,
		...summary(p),
		nameParts: p.name,
		...(p.nickname && { nickname: p.nickname }),
		organizations: p.organizations,
		labels: p.labels,
		// Notes and "about" are the user's private words: a scope of their own.
		...(notes && {
			about: p.about,
			notes: p.notes
				.slice(-20)
				.map((n) => ({ at: iso(n.at), text: n.text, ...(n.by && { by: n.by }) }))
		})
	};
}

const personNameInput = z.object({
	prefix: z.string().max(100).optional(),
	given: z.string().max(200).optional(),
	middle: z.string().max(200).optional(),
	family: z.string().max(200).optional(),
	suffix: z.string().max(100).optional()
});

const labelledInput = z.object({
	value: z.string().trim().min(1).max(500),
	type: z.string().trim().max(100).optional(),
	primary: z.boolean().optional()
});

const addressInput = z.object({
	formatted: z.string().trim().min(1).max(2000),
	type: z.string().trim().max(100).optional()
});

const organizationInput = z.object({
	name: z.string().trim().max(200).optional(),
	title: z.string().trim().max(200).optional(),
	department: z.string().trim().max(200).optional()
});

const birthdayInput = z.object({
	month: z.number().int().min(1).max(12),
	day: z.number().int().min(1).max(31),
	year: z.number().int().min(1).max(9999).optional()
});

function normalizePhones(phones: z.infer<typeof labelledInput>[]): Labelled[] {
	return phones.map((p) => {
		const canonical = e164(p.value);
		return {
			value: p.value,
			...(p.type && { type: p.type }),
			...(p.primary !== undefined && { primary: p.primary }),
			...(canonical && { e164: canonical })
		};
	});
}

const createPersonInput = z.object({
	fullName: z.string().trim().min(1).max(300).optional(),
	name: personNameInput.optional(),
	nickname: z.string().trim().max(200).optional(),
	tier: z.string().max(40).optional(),
	about: z.string().max(2000).default(''),
	labels: z.array(z.string().trim().min(1).max(120)).max(100).default([]),
	phones: z.array(labelledInput).max(50).default([]),
	emails: z.array(labelledInput).max(50).default([]),
	addresses: z.array(addressInput).max(20).default([]),
	organizations: z.array(organizationInput).max(20).default([]),
	urls: z.array(labelledInput).max(50).default([]),
	birthday: birthdayInput.optional(),
	keepInTouchDays: z.number().int().min(0).max(3650).optional(),
	doNotContact: z.boolean().optional(),
	noReplies: z.boolean().optional(),
	note: z.string().trim().min(1).max(20_000).optional(),
	key
});

export async function createPersonTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:write');
	const q = createPersonInput.parse(input);
	const resolvedName = q.name ?? (q.fullName ? splitName(q.fullName) : {});
	const hasIdentity =
		resolvedName.given ||
		resolvedName.family ||
		q.nickname ||
		q.organizations.some((o) => o.name) ||
		q.emails.length > 0 ||
		q.phones.length > 0;
	if (!hasIdentity) {
		return {
			created: false as const,
			why: 'Give at least a name, nickname, organization, email, or phone.'
		};
	}

	const settings = await tiersFor(db, who.ownerId, q.tier);
	const tier = q.tier ?? (findTier(settings, 'Acquaintance') ? 'Acquaintance' : settings.added);

	const personId = q.key ? deterministicId('person', who, q.key) : crypto.randomUUID();
	const { people } = await load(db, who.ownerId);
	const existing = people.find((p) => p.id === personId);
	if (existing) {
		return { created: true as const, duplicate: true, person: summary(existing) };
	}

	const now = new Date();
	const phones = normalizePhones(q.phones);
	const primaryPhone = phones.find((p) => p.primary) ?? phones[0];
	const record: Person = {
		...emptyContact(),
		id: personId,
		name: resolvedName,
		...(q.nickname && { nickname: q.nickname }),
		phones,
		emails: q.emails,
		addresses: q.addresses,
		organizations: q.organizations,
		urls: q.urls,
		labels: [...new Set(q.labels)],
		...(q.birthday && { birthday: q.birthday }),
		tier,
		about: q.about,
		...(q.doNotContact !== undefined && { doNotContact: q.doNotContact }),
		...(q.noReplies !== undefined && { noReplies: q.noReplies }),
		...(q.keepInTouchDays !== undefined && { keepInTouchDays: q.keepInTouchDays }),
		...(primaryPhone && { mainNumber: primaryPhone.e164 || primaryPhone.value }),
		identities: [],
		notes: q.note ? [{ id: crypto.randomUUID(), text: q.note, at: now, by: asked(who) }] : []
	};

	const [res] = await save(db, who.ownerId, [{ kind: 'person', version: 0, record }]);
	if (!res.ok) return { created: false as const, why: `Save failed (${res.why}).` };
	syncSoon(db, isDev(), who.ownerId);
	announce();
	return { created: true as const, person: summary(record) };
}

const updatePersonInput = z.object({
	id: recordId,
	fullName: z.string().trim().min(1).max(300).optional(),
	name: personNameInput.optional(),
	nickname: z.string().trim().max(200).nullable().optional(),
	tier: z.string().max(40).optional(),
	about: z.string().max(2000).optional(),
	labels: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
	addLabels: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
	removeLabels: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
	phones: z.array(labelledInput).max(50).optional(),
	emails: z.array(labelledInput).max(50).optional(),
	addresses: z.array(addressInput).max(20).optional(),
	organizations: z.array(organizationInput).max(20).optional(),
	urls: z.array(labelledInput).max(50).optional(),
	birthday: birthdayInput.nullable().optional(),
	keepInTouchDays: z.number().int().min(0).max(3650).nullable().optional(),
	doNotContact: z.boolean().optional(),
	noReplies: z.boolean().optional(),
	archived: z.boolean().optional()
});

export async function updatePersonTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:write');
	const q = updatePersonInput.parse(input);
	await tiersFor(db, who.ownerId, q.tier);
	const { people, versions } = await load(db, who.ownerId);
	const current = people.find((p) => p.id === q.id);
	if (!current) return { updated: false as const, why: 'Contact not found.' };

	let labels = q.labels ? [...q.labels] : [...current.labels];
	if (q.addLabels?.length) labels.push(...q.addLabels);
	if (q.removeLabels?.length) {
		const drop = new Set(q.removeLabels);
		labels = labels.filter((l) => !drop.has(l));
	}
	labels = [...new Set(labels)];

	const nextName = q.name
		? { ...current.name, ...q.name }
		: q.fullName
			? splitName(q.fullName)
			: current.name;

	const record: Person = {
		...current,
		name: nextName,
		nickname:
			q.nickname === null
				? undefined
				: q.nickname !== undefined
					? q.nickname || undefined
					: current.nickname,
		...(q.tier !== undefined && { tier: q.tier }),
		...(q.about !== undefined && { about: q.about }),
		labels,
		...(q.phones !== undefined && { phones: normalizePhones(q.phones) }),
		...(q.emails !== undefined && { emails: q.emails }),
		...(q.addresses !== undefined && { addresses: q.addresses }),
		...(q.organizations !== undefined && { organizations: q.organizations }),
		...(q.urls !== undefined && { urls: q.urls }),
		birthday: q.birthday === null ? undefined : (q.birthday ?? current.birthday),
		keepInTouchDays:
			q.keepInTouchDays === null
				? undefined
				: q.keepInTouchDays !== undefined
					? q.keepInTouchDays
					: current.keepInTouchDays,
		...(q.doNotContact !== undefined && { doNotContact: q.doNotContact }),
		...(q.noReplies !== undefined && { noReplies: q.noReplies }),
		archivedAt:
			q.archived === true
				? (current.archivedAt ?? new Date())
				: q.archived === false
					? undefined
					: current.archivedAt
	};

	const version = versions[`person:${current.id}`] ?? 1;
	const [res] = await save(db, who.ownerId, [{ kind: 'person', version, record }]);
	if (!res.ok) return { updated: false as const, why: `Save failed (${res.why}).` };
	syncSoon(db, isDev(), who.ownerId);
	announce();
	return { updated: true as const, person: summary(record), archived: !!record.archivedAt };
}

const addPersonNoteInput = z.object({
	personId: recordId,
	text: z.string().trim().min(1).max(20_000),
	key
});

export async function addPersonNoteTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:write');
	const q = addPersonNoteInput.parse(input);
	const { people, versions } = await load(db, who.ownerId);
	const current = people.find((p) => p.id === q.personId && !p.archivedAt);
	if (!current) return { added: false as const, why: 'Contact not found.' };

	const noteId = q.key ? deterministicId('note', who, q.key) : crypto.randomUUID();
	if (current.notes.some((n) => n.id === noteId)) {
		return { added: true as const, duplicate: true, noteId };
	}

	const record: Person = {
		...current,
		notes: [...current.notes, { id: noteId, text: q.text, at: new Date(), by: asked(who) }]
	};
	const version = versions[`person:${current.id}`] ?? 1;
	const [res] = await save(db, who.ownerId, [{ kind: 'person', version, record }]);
	if (!res.ok) return { added: false as const, why: `Save failed (${res.why}).` };
	announce();
	return { added: true as const, noteId };
}

const deletePersonInput = z.object({ id: recordId });

export async function deletePersonTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:write');
	const q = deletePersonInput.parse(input);
	const { people, versions } = await load(db, who.ownerId);
	const current = people.find((p) => p.id === q.id);
	if (!current) return { archived: false as const, why: 'Contact not found.' };
	if (current.archivedAt) return { archived: true as const, id: current.id };

	const record: Person = { ...current, archivedAt: new Date() };
	const version = versions[`person:${current.id}`] ?? 1;
	const [res] = await save(db, who.ownerId, [{ kind: 'person', version, record }]);
	if (!res.ok) return { archived: false as const, why: `Save failed (${res.why}).` };
	announce();
	return { archived: true as const, id: current.id };
}

// ---- tasks (read & full CRUD)

const listTasks = z.object({
	status: z.enum(['todo', 'doing', 'done', 'wont-do']).optional(),
	assignee: id.optional(),
	personId: id.optional(),
	limit
});

function taskView(t: Task) {
	return {
		id: t.id,
		type: t.type,
		title: t.title,
		reason: t.reason,
		status: t.status,
		priority: t.priority,
		assignee: t.assignee,
		...(t.source && { source: t.source }),
		...(t.personId && { personId: t.personId }),
		...(t.conversationId && { conversationId: t.conversationId }),
		...(t.dueOn && { dueOn: t.dueOn }),
		...(t.snoozedUntil && { snoozedUntil: iso(t.snoozedUntil) }),
		...(t.wakeOnReply && { untilReply: true })
	};
}

export async function listTasksTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:read');
	const q = listTasks.parse(input);
	const { people, tasks } = await load(db, who.ownerId);
	const found = unarchived(tasks, people).filter(
		(t) =>
			(!q.status || t.status === currentStatus(q.status)) &&
			(!q.assignee || t.assignee === q.assignee) &&
			(!q.personId || t.personId === q.personId)
	);
	return { tasks: found.slice(0, q.limit).map(taskView), more: found.length > q.limit };
}

export async function getTaskTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:read');
	const { id } = byId.parse(input);
	const { people, tasks } = await load(db, who.ownerId);
	const t = unarchived(tasks, people).find((x) => x.id === id);
	// The opener is suggested wording the user may send: it comes with the task's own scope.
	return t ? { found: true as const, ...taskView(t), opener: t.opener } : { found: false as const };
}

const taskTypeEnum = z.enum(['reply', 'follow-up', 'reach-out', 'identity', 'own']);
const taskPriorityEnum = z.enum(['High', 'Medium', 'Low']);
const taskStatusEnum = z.enum(['todo', 'doing', 'done', 'wont-do']);
/** A preset, or the morning of a date. */
const snoozeInput = z.union([z.enum(['later', 'tomorrow', 'next-week']), z.iso.date()]);
type SnoozeInput = z.infer<typeof snoozeInput>;
const wakeAt = (snooze: SnoozeInput, now: Date) =>
	snooze === 'later' || snooze === 'tomorrow' || snooze === 'next-week'
		? snoozeTime(snooze, now)
		: morningOf(snooze)!;

const createTaskInput = z.object({
	title: z.string().trim().min(1).max(200),
	type: taskTypeEnum.default('own'),
	reason: z.string().max(2000).default(''),
	personId: recordId.optional(),
	conversationId: recordId.optional(),
	priority: taskPriorityEnum.default('Medium'),
	status: taskStatusEnum.default('todo'),
	assignee: recordId.default('me'),
	dueOn: z.iso.date().optional(),
	opener: z.string().max(5000).optional(),
	snooze: snoozeInput.optional(),
	untilReply: z.boolean().optional(),
	key
});

export async function createTaskTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:write');
	const q = createTaskInput.parse(input);
	const { people, tasks } = await load(db, who.ownerId);
	if (q.personId && !people.some((p) => p.id === q.personId && !p.archivedAt)) {
		return { created: false as const, why: 'Contact not found.' };
	}
	if (!(await assigneeExists(db, who.ownerId, q.assignee))) {
		return { created: false as const, why: 'Assignee not found.' };
	}

	const dedupeKey = q.key ? `mcp:${who.kind}:${who.id}:${q.key}` : undefined;
	if (dedupeKey) {
		const dup = tasks.find((t) => t.dedupeKey === dedupeKey && !t.archivedAt);
		if (dup) return { created: true as const, duplicate: true, task: taskView(dup) };
	}

	const now = new Date();
	const taskId = q.key ? deterministicId('task', who, q.key) : crypto.randomUUID();
	const record: Task = {
		id: taskId,
		type: q.type,
		...(q.personId && { personId: q.personId }),
		...(q.conversationId && { conversationId: q.conversationId }),
		title: q.title,
		reason: q.reason,
		source: 'agent',
		...(dedupeKey && { dedupeKey }),
		assignee: q.assignee,
		priority: q.priority,
		since: now,
		...(q.dueOn && { dueOn: q.dueOn }),
		...(q.opener && { opener: q.opener }),
		status: currentStatus(q.status),
		...((q.snooze || q.untilReply) && { snoozedUntil: wakeAt(q.snooze ?? 'next-week', now) }),
		...(q.untilReply && { wakeOnReply: true })
	};

	const [res] = await save(db, who.ownerId, [{ kind: 'task', version: 0, record }]);
	if (!res.ok) return { created: false as const, why: `Save failed (${res.why}).` };
	announce();
	return { created: true as const, task: taskView(record) };
}

const updateTaskInput = z.object({
	id: recordId,
	title: z.string().trim().min(1).max(200).optional(),
	type: taskTypeEnum.optional(),
	reason: z.string().max(2000).optional(),
	personId: recordId.nullable().optional(),
	conversationId: recordId.nullable().optional(),
	priority: taskPriorityEnum.optional(),
	status: taskStatusEnum.optional(),
	assignee: recordId.optional(),
	dueOn: z.iso.date().nullable().optional(),
	opener: z.string().max(5000).nullable().optional(),
	snooze: snoozeInput.nullable().optional(),
	untilReply: z.boolean().optional(),
	archived: z.boolean().optional()
});

export async function updateTaskTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:write');
	const q = updateTaskInput.parse(input);
	const { people, tasks, versions } = await load(db, who.ownerId);
	const current = tasks.find((t) => t.id === q.id);
	if (!current) return { updated: false as const, why: 'Task not found.' };
	if (q.personId && !people.some((p) => p.id === q.personId && !p.archivedAt)) {
		return { updated: false as const, why: 'Contact not found.' };
	}
	if (q.assignee !== undefined && !(await assigneeExists(db, who.ownerId, q.assignee))) {
		return { updated: false as const, why: 'Assignee not found.' };
	}

	const now = new Date();
	const nextStatus = currentStatus(q.status ?? current.status);
	const closing = nextStatus === 'done' || nextStatus === 'wont-do';
	const snoozedUntil =
		closing || q.snooze === null
			? undefined
			: q.snooze
				? wakeAt(q.snooze, now)
				: q.untilReply
					? wakeAt('next-week', now)
					: current.snoozedUntil;
	const wakeOnReply = snoozedUntil
		? (q.untilReply ?? (q.snooze ? false : current.wakeOnReply))
		: false;

	const record: Task = {
		...current,
		...(q.title !== undefined && { title: q.title }),
		...(q.type !== undefined && { type: q.type }),
		...(q.reason !== undefined && { reason: q.reason }),
		personId: q.personId === null ? undefined : (q.personId ?? current.personId),
		conversationId:
			q.conversationId === null ? undefined : (q.conversationId ?? current.conversationId),
		...(q.priority !== undefined && { priority: q.priority }),
		status: nextStatus,
		...(q.assignee !== undefined && { assignee: q.assignee }),
		dueOn: q.dueOn === null ? undefined : (q.dueOn ?? current.dueOn),
		opener: q.opener === null ? undefined : (q.opener ?? current.opener),
		snoozedUntil,
		wakeOnReply: wakeOnReply || undefined,
		statusChangedAt:
			q.status !== undefined || q.snooze !== undefined || q.untilReply !== undefined
				? now
				: current.statusChangedAt,
		archivedAt:
			q.archived === true
				? (current.archivedAt ?? now)
				: q.archived === false
					? undefined
					: current.archivedAt
	};

	const version = versions[`task:${current.id}`] ?? 1;
	const [res] = await save(db, who.ownerId, [{ kind: 'task', version, record }]);
	if (!res.ok) return { updated: false as const, why: `Save failed (${res.why}).` };
	announce();
	return { updated: true as const, task: taskView(record), archived: !!record.archivedAt };
}

const deleteTaskInput = z.object({ id: recordId });

export async function deleteTaskTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:write');
	const q = deleteTaskInput.parse(input);
	const { tasks, versions } = await load(db, who.ownerId);
	const current = tasks.find((t) => t.id === q.id);
	if (!current) return { deleted: false as const, why: 'Task not found.' };

	if (!current.archivedAt) {
		const record: Task = { ...current, archivedAt: new Date() };
		const version = versions[`task:${current.id}`] ?? 1;
		const [res] = await save(db, who.ownerId, [{ kind: 'task', version, record }]);
		if (!res.ok) return { deleted: false as const, why: `Save failed (${res.why}).` };
		announce();
	}
	return { deleted: true as const, id: q.id, mode: 'archived' as const };
}

// ---- channels

/** Which channels are on. A switched-off one is neither read nor sent on, and nothing waits there. */
export async function listChannelsTool(db: Db, who: Principal, _input: unknown) {
	need(who, 'channels:read');
	const { problem, lastReadAt } = await readProblem(db, who.ownerId);
	return {
		channels: await channelStates(db, who.ownerId),
		// Whether messages are coming in, without saying what went wrong.
		reading: { ok: !problem, ...(lastReadAt && { lastReadAt: iso(lastReadAt) }) }
	};
}

// ---- conversations & messages

const listConversations = z.object({
	kind: z.enum(['all', 'direct', 'group']).default('all'),
	channel: z.string().trim().min(1).max(80).default('all'),
	unread: z.boolean().default(false),
	unanswered: z.boolean().default(false),
	/** Looks inside message text, so it needs the text scope. */
	search: z.string().max(200).default(''),
	limit,
	before: cursor
});

export async function listConversationsTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:meta');
	const q = listConversations.parse(input);
	if (q.search.trim()) need(who, 'messages:read');
	const text = hasScope(who, 'messages:read');
	const { people } = await load(db, who.ownerId);
	const names = new Map(people.map((p) => [p.id, displayName(p)]));
	const page = await inbox(db, who.ownerId, {
		kind: q.kind,
		channel: q.channel,
		unread: q.unread,
		unanswered: q.unanswered,
		search: q.search,
		limit: q.limit,
		before: since(q.before)
	});
	const rows = page.rows.map(({ conversation: c, message: m }) => ({
		id: c.id,
		channel: c.channel,
		kind: c.kind,
		...(c.title && { title: outsiderName(c.title, 200) }),
		people: c.participantIds.map((p) => ({ id: p, name: names.get(p) ?? 'Unknown' })),
		unread: !!c.unread,
		unanswered: !!c.unanswered,
		...(c.soon && { soon: c.soon }),
		...(c.automated && { automated: true }),
		lastAt: iso(c.lastAt),
		theirAt: iso(c.theirAt),
		...(text && !m.deleted && { latest: untrusted(m.text, 300) })
	}));
	const last = page.rows.at(-1);
	return {
		notice: NOTICE,
		conversations: rows,
		next: next(
			page.more,
			last && { at: last.conversation.lastAt, id: last.conversation.id, rank: last.rank }
		)
	};
}

export const listUnansweredTool = (db: Db, who: Principal, input: unknown) =>
	listConversationsTool(db, who, { ...(input as object), unanswered: true });

const getConversation = z
	.object({ conversationId: id.optional(), personId: id.optional(), limit, before: cursor })
	.refine((v) => !!v.conversationId !== !!v.personId, 'Give a conversationId or a personId.');

/**
 * Who a message is from, for an agent. A linked contact is shown by your own name for them.
 * Anyone else's name was chosen by them, so it is marked untrusted, and a name that is only
 * their number or username (what the app falls back to) is "Unknown".
 */
async function senderNames(db: Db, ownerId: string, ids: string[]) {
	const { people } = await load(db, ownerId);
	const contacts = new Map(people.map((p) => [p.id, displayName(p)]));
	const others = [...new Set(ids)].filter((i) => i !== 'me' && !contacts.has(i));
	const found = others.length
		? await db
				.select()
				.from(channelIdentity)
				.where(and(eq(channelIdentity.ownerId, ownerId), inArray(channelIdentity.id, others)))
		: [];
	const named = new Map(
		found.map((i) => [i.id, i.name && i.name !== i.handle ? outsiderName(i.name) : 'Unknown'])
	);
	return (id: string) => contacts.get(id) ?? named.get(id) ?? 'Unknown';
}

export async function getConversationTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:meta');
	const q = getConversation.parse(input);
	const text = hasScope(who, 'messages:read');
	const page = await chat(db, who.ownerId, {
		conversation: q.conversationId,
		person: q.personId,
		limit: q.limit,
		before: since(q.before)
	});
	const nameOf = await senderNames(
		db,
		who.ownerId,
		page.messages.map((m) => m.senderId)
	);
	const messages = page.messages.map((m) => ({
		id: m.id,
		conversationId: m.conversationId,
		from: m.senderId === 'me' ? 'me' : { id: m.senderId, name: nameOf(m.senderId) },
		at: iso(m.at),
		...(m.reaction && { reaction: true }),
		...(m.deleted && { deleted: true }),
		...(m.attachments?.length && { attachments: m.attachments.map((a) => a.type) }),
		// A message its sender took back keeps its text in the app, but not in an agent's hands.
		...(text && !m.deleted && { text: untrusted(m.text) })
	}));
	const oldest = page.messages[0];
	return {
		notice: NOTICE,
		conversations: page.conversations.map((c) => ({
			id: c.id,
			channel: c.channel,
			kind: c.kind,
			...(c.title && { title: outsiderName(c.title, 200) }),
			unanswered: !!c.unanswered
		})),
		messages,
		next: next(page.older, oldest && { at: oldest.at, id: oldest.id })
	};
}

const saveDraftInput = z.object({
	conversationId: id,
	personId: recordId.optional(),
	text: z.string().trim().min(1).max(5000),
	why: why,
	key
});

export async function saveDraftTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:write');
	const q = saveDraftInput.parse(input);
	const [conv] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, who.ownerId), eq(conversation.id, q.conversationId)));
	if (!conv) return { saved: false as const, why: 'No such conversation.' };

	const res = await saveDraft(db, who.ownerId, {
		conversationId: q.conversationId,
		personId: q.personId,
		text: q.text,
		why: q.why || `Suggested by ${asked(who)}`,
		by: asked(who),
		dedupeKey: q.key ? `mcp:${who.kind}:${who.id}:${q.key}` : undefined,
		basedOnMessageAt: conv.theirLastAt ?? conv.lastMessageAt ?? undefined
	});
	return { saved: true as const, ...res };
}

const updateConversationInput = z.object({
	conversationId: id,
	needsReply: z.boolean().optional(),
	unread: z.boolean().optional(),
	soon: z.enum(['now', 'day']).nullable().optional()
});

export async function updateConversationTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:write');
	const q = updateConversationInput.parse(input);
	const [conv] = await db
		.select()
		.from(conversation)
		.where(and(eq(conversation.ownerId, who.ownerId), eq(conversation.id, q.conversationId)));
	if (!conv) return { updated: false as const, why: 'No such conversation.' };

	const now = new Date();
	const anchor = conv.lastMessageAt ?? now;
	const patch: Partial<typeof conversation.$inferInsert> = { updatedAt: now };
	if (q.needsReply === true) {
		patch.needsReplyAt = now;
		patch.noReplyAt = null;
	} else if (q.needsReply === false) {
		patch.noReplyAt = anchor;
		patch.needsReplyAt = null;
	}
	if (q.unread === true) {
		patch.markedUnread = true;
	} else if (q.unread === false) {
		patch.markedUnread = false;
		patch.seenAt = anchor;
	}
	if (q.soon !== undefined) {
		patch.soon = q.soon;
	}

	await db
		.update(conversation)
		.set(patch)
		.where(and(eq(conversation.ownerId, who.ownerId), eq(conversation.id, q.conversationId)));
	announce();
	return { updated: true as const, conversationId: q.conversationId };
}

const sendMessageInput = z.object({
	conversationId: id,
	text: z.string().trim().min(1).max(10_000),
	replyToId: id.optional(),
	key
});

export async function sendMessageTool(
	db: Db,
	who: Principal,
	input: unknown,
	beeperOverride?: BeeperSender
) {
	need(who, 'messages:send');
	const q = sendMessageInput.parse(input);
	try {
		await ensureAutomatedRecipientAllowed(db, who.ownerId, q.conversationId);
		const beeper = beeperOverride ?? (await senderFor(db, who.ownerId));
		if (!beeper) {
			return {
				sent: false as const,
				why: 'Sending is switched off or not configured in Settings → Channels.'
			};
		}
		const sendId = q.key ? deterministicId('mcp-send', who, q.key) : crypto.randomUUID();
		const out = await sendMessage(
			db,
			who.ownerId,
			{
				id: sendId,
				conversationId: q.conversationId,
				text: q.text,
				replyToId: q.replyToId
			},
			beeper
		);
		if (out.state !== 'failed') readSoon();
		announce();
		return {
			sent: out.state !== 'failed',
			id: out.id,
			conversationId: out.conversationId,
			state: out.state,
			...(out.problem && { problem: out.problem })
		};
	} catch (err) {
		if (err instanceof Refused) return { sent: false as const, why: err.message };
		throw err;
	}
}

const scheduleMessageInput = z.object({
	conversationId: id,
	text: z.string().trim().min(1).max(10_000),
	at: z.iso.datetime(),
	replyToId: id.optional(),
	key
});

export async function scheduleMessageTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:send');
	const q = scheduleMessageInput.parse(input);
	try {
		await ensureAutomatedRecipientAllowed(db, who.ownerId, q.conversationId);
		const sendId = q.key ? deterministicId('mcp-sched', who, q.key) : crypto.randomUUID();
		const out = await scheduleMessage(db, who.ownerId, {
			id: sendId,
			conversationId: q.conversationId,
			text: q.text,
			at: new Date(q.at),
			replyToId: q.replyToId
		});
		announce();
		return {
			scheduled: true as const,
			id: out.id,
			conversationId: out.conversationId,
			state: out.state,
			wantedAt: iso(out.wantedAt),
			sendAt: iso(out.sendAt)
		};
	} catch (err) {
		if (err instanceof Refused) return { scheduled: false as const, why: err.message };
		throw err;
	}
}

const cancelScheduledInput = z.object({ id });

export async function cancelScheduledMessageTool(db: Db, who: Principal, input: unknown) {
	need(who, 'messages:send');
	const q = cancelScheduledInput.parse(input);
	try {
		await cancel(db, who.ownerId, q.id);
		announce();
		return { cancelled: true as const, id: q.id };
	} catch (err) {
		if (err instanceof Refused) return { cancelled: false as const, why: err.message };
		throw err;
	}
}

const reactToMessageInput = z.object({
	conversationId: id,
	messageId: id,
	reaction: z.string().trim().min(1).max(32),
	on: z.boolean().default(true)
});

export async function reactToMessageTool(
	db: Db,
	who: Principal,
	input: unknown,
	beeperOverride?: BeeperSender
) {
	need(who, 'messages:send');
	const q = reactToMessageInput.parse(input);
	try {
		const beeper = beeperOverride ?? (await senderFor(db, who.ownerId));
		if (!beeper) {
			return {
				reacted: false as const,
				why: 'Sending is switched off or not configured in Settings → Channels.'
			};
		}
		const done = await reactTo(
			db,
			who.ownerId,
			{
				conversationId: q.conversationId,
				messageId: q.messageId,
				key: q.reaction,
				on: q.on
			},
			beeper
		);
		readSoon();
		announce();
		return { reacted: true as const, myReactions: done.myReactions };
	} catch (err) {
		if (err instanceof Refused) return { reacted: false as const, why: err.message };
		throw err;
	}
}

// ---- proposals: 1-tap human review flow (`:propose` scopes)

async function ask(db: Db, who: Principal, input: Parameters<typeof propose>[2]) {
	try {
		const { id, added } = await propose(db, who.ownerId, input);
		return {
			proposed: true as const,
			id,
			...(!added && { duplicate: true }),
			next: 'The user has to tap Apply on the board. Nothing has changed yet.'
		};
	} catch (err) {
		if (err instanceof Declined) return { proposed: false as const, why: err.message };
		throw err;
	}
}

const proposeTask = z.object({
	title: z.string().min(1).max(200),
	reason: why,
	personId: id.optional(),
	priority: z.enum(['High', 'Medium', 'Low']).default('Medium'),
	dueOn: z.iso.date().optional(),
	opener: z.string().max(2000).optional(),
	key
});

export async function proposeTaskTool(db: Db, who: Principal, input: unknown) {
	need(who, 'tasks:propose');
	const q = proposeTask.parse(input);
	return ask(db, who, { ...q, kind: 'task', by: asked(who) });
}

const proposeNote = z.object({
	personId: id,
	note: z.string().min(1).max(2000),
	reason: why,
	key
});

export async function proposeNoteTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:propose');
	const q = proposeNote.parse(input);
	return ask(db, who, { ...q, kind: 'note', by: asked(who) });
}

const proposeTier = z.object({ personId: id, tier: z.string().max(40), reason: why, key });

export async function proposeTierTool(db: Db, who: Principal, input: unknown) {
	need(who, 'people:propose');
	const q = proposeTier.parse(input);
	await tiersFor(db, who.ownerId, q.tier);
	return ask(db, who, { ...q, kind: 'tier', by: asked(who) });
}

// ---- rules (YAML automations: read, propose, and direct CRUD)

export async function listRulesTool(db: Db, who: Principal, _input: unknown) {
	need(who, 'rules:read');
	const rules = await listRules(db, who.ownerId);
	return {
		rules: rules.map((r) => ({
			id: r.id,
			name: r.name,
			enabled: r.enabled,
			summary: r.summary,
			triggerKinds: r.triggerKinds,
			nextRunAt: iso(r.nextRunAt ?? undefined),
			lastRunAt: iso(r.lastRunAt ?? undefined),
			lastStatus: r.lastStatus,
			yaml: r.yaml
		}))
	};
}

const dryRunRuleInput = z.object({
	yaml: z.string().min(1).max(20_000)
});

export async function dryRunRuleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:read');
	const { yaml } = dryRunRuleInput.parse(input);
	const parsed = parseAutomationYaml(yaml);
	if (!parsed.ok) return { ok: false as const, error: parsed.error };
	const matches = await executeRuleSweep(db, who.ownerId, 'mcp-dry-run', parsed.config, {
		dryRun: true,
		executeAgentsInDryRun: false
	});
	return {
		ok: true as const,
		name: parsed.config.name,
		matchCount: matches.length,
		matches: matches.slice(0, 20).map((m) => ({
			targetKind: m.targetKind,
			targetId: m.targetId,
			targetLabel: m.targetLabel,
			reason: m.reason,
			status: m.status,
			previews: m.previews
		}))
	};
}

const proposeRuleInput = z.object({
	yaml: z.string().min(1).max(20_000),
	ruleId: id.optional(),
	reason: why,
	key
});

export async function proposeRuleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:propose');
	const q = proposeRuleInput.parse(input);
	const parsed = parseAutomationYaml(q.yaml);
	if (!parsed.ok) return { proposed: false as const, why: parsed.error };
	return ask(db, who, {
		kind: 'rule',
		by: asked(who),
		ruleId: q.ruleId,
		ruleName: parsed.config.name,
		ruleYaml: q.yaml,
		reason: q.reason || `Proposed YAML automation rule “${parsed.config.name}”`,
		key: q.key
	});
}

const createRuleInput = z.object({
	yaml: z.string().min(1).max(30_000),
	enabled: z.boolean().default(false)
});

export async function createRuleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:write');
	const q = createRuleInput.parse(input);
	try {
		const rule = await createRule(db, who.ownerId, q);
		await reloadAutomationSchedule();
		return {
			created: true as const,
			rule: {
				id: rule.id,
				name: rule.name,
				enabled: rule.enabled,
				summary: rule.summary
			}
		};
	} catch (err) {
		if (err instanceof RuleError) return { created: false as const, why: err.message };
		throw err;
	}
}

const updateRuleInput = z.object({
	id: recordId,
	yaml: z.string().min(1).max(30_000).optional(),
	enabled: z.boolean().optional()
});

export async function updateRuleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:write');
	const q = updateRuleInput.parse(input);
	try {
		const rule = await updateRule(db, who.ownerId, q.id, {
			yaml: q.yaml,
			enabled: q.enabled
		});
		if (!rule) return { updated: false as const, why: 'Rule not found.' };
		await reloadAutomationSchedule();
		return {
			updated: true as const,
			rule: {
				id: rule.id,
				name: rule.name,
				enabled: rule.enabled,
				summary: rule.summary
			}
		};
	} catch (err) {
		if (err instanceof RuleError) return { updated: false as const, why: err.message };
		throw err;
	}
}

const deleteRuleInput = z.object({ id: recordId });

export async function deleteRuleTool(db: Db, who: Principal, input: unknown) {
	need(who, 'rules:write');
	const q = deleteRuleInput.parse(input);
	const ok = await removeRule(db, who.ownerId, q.id);
	if (!ok) return { deleted: false as const, why: 'Rule not found.' };
	await reloadAutomationSchedule();
	return { deleted: true as const, id: q.id };
}

/** Every tool, by the name an agent sees: what it does, what it takes, and what it needs. */
export const TOOLS = {
	whoami: {
		scope: undefined,
		about: 'Say who you are and which scopes you hold.',
		input: z.object({}),
		run: whoami
	},
	search_people: {
		scope: 'people:read',
		about: 'Find people by name, nickname, organization or label. Names, tier and channels only.',
		input: searchPeople,
		run: searchPeopleTool
	},
	get_person: {
		scope: 'people:read',
		about: 'One person. Notes and "about" come only with the people:notes scope.',
		input: byId,
		run: getPersonTool
	},
	create_person: {
		scope: 'people:write',
		write: true,
		about:
			'Create a contact directly (name, tier, phones, emails, labels, birthday, notes). Syncs to Google Contacts if connected.',
		input: createPersonInput,
		run: createPersonTool
	},
	update_person: {
		scope: 'people:write',
		write: true,
		about:
			'Update an existing contact directly (name, tier, about, labels, phones, emails, birthday, keep-in-touch cadence, doNotContact, noReplies, or archive state).',
		input: updatePersonInput,
		run: updatePersonTool
	},
	add_person_note: {
		scope: 'people:write',
		write: true,
		about: 'Append a timestamped note directly to a contact, attributed to this agent.',
		input: addPersonNoteInput,
		run: addPersonNoteTool
	},
	delete_person: {
		scope: 'people:write',
		write: true,
		destructive: true,
		about:
			'Archive a contact (restorable; preserves message history and never deletes from Google).',
		input: deletePersonInput,
		run: deletePersonTool
	},
	list_tasks: {
		scope: 'tasks:read',
		about: 'Tasks on the board, by status, assignee or person.',
		input: listTasks,
		run: listTasksTool
	},
	get_task: {
		scope: 'tasks:read',
		about: 'One task, with its suggested opener.',
		input: byId,
		run: getTaskTool
	},
	create_task: {
		scope: 'tasks:write',
		write: true,
		about: 'Create a task directly on the board. Pass an optional key to make retries idempotent.',
		input: createTaskInput,
		run: createTaskTool
	},
	update_task: {
		scope: 'tasks:write',
		write: true,
		about:
			'Update a task directly (title, status, priority, assignee, dueOn, opener, snooze, or archive state).',
		input: updateTaskInput,
		run: updateTaskTool
	},
	delete_task: {
		scope: 'tasks:write',
		write: true,
		destructive: true,
		about: 'Delete a task: it is archived, so it can be restored.',
		input: deleteTaskInput,
		run: deleteTaskTool
	},
	propose_task: {
		scope: 'tasks:propose',
		write: true,
		about:
			'Suggest a task. It waits on the board as "Proposed" until the user taps Apply. Give a key to make a retry safe.',
		input: proposeTask,
		run: proposeTaskTool
	},
	propose_note: {
		scope: 'people:propose',
		write: true,
		about:
			'Suggest a note to add to a person. It is added, marked as yours, only when the user taps Apply.',
		input: proposeNote,
		run: proposeNoteTool
	},
	propose_tier: {
		scope: 'people:propose',
		write: true,
		about: 'Suggest a different tier for a person. It changes only when the user taps Apply.',
		input: proposeTier,
		run: proposeTierTool
	},
	list_channels: {
		scope: 'channels:read',
		about:
			'Which channels are switched on or off, and whether messages are coming in. Off means nothing is read from or sent on it.',
		input: z.object({}),
		run: listChannelsTool
	},
	list_conversations: {
		scope: 'messages:meta',
		about:
			'Conversations, newest first: who, channel, unread, unanswered, times. Words only with messages:read.',
		input: listConversations,
		run: listConversationsTool
	},
	list_unanswered: {
		scope: 'messages:meta',
		about: 'Conversations waiting for the user to reply.',
		input: listConversations.omit({ unanswered: true }),
		run: listUnansweredTool
	},
	get_conversation: {
		scope: 'messages:meta',
		about:
			'Messages of one conversation, or of one person, 20 at a time. Words only with messages:read, and always untrusted.',
		input: getConversation,
		run: getConversationTool
	},
	save_draft: {
		scope: 'messages:write',
		write: true,
		about: 'Save a suggested reply draft directly on a conversation without sending it.',
		input: saveDraftInput,
		run: saveDraftTool
	},
	update_conversation: {
		scope: 'messages:write',
		write: true,
		about: 'Update a conversation’s needsReply, unread, or urgency (soon) state.',
		input: updateConversationInput,
		run: updateConversationTool
	},
	send_message: {
		scope: 'messages:send',
		write: true,
		external: true,
		about:
			'Send a message on a conversation immediately (subject to channel toggles, doNotContact, and rate limits). Pass key for safe retries.',
		input: sendMessageInput,
		run: sendMessageTool
	},
	schedule_message: {
		scope: 'messages:send',
		write: true,
		external: true,
		about:
			'Schedule a message for a future ISO datetime (at least 5 minutes out; held if they reply before then).',
		input: scheduleMessageInput,
		run: scheduleMessageTool
	},
	cancel_scheduled_message: {
		scope: 'messages:send',
		write: true,
		about: 'Cancel a scheduled or held outbox message before it is sent.',
		input: cancelScheduledInput,
		run: cancelScheduledMessageTool
	},
	react_to_message: {
		scope: 'messages:send',
		write: true,
		external: true,
		about: 'Add or remove an emoji reaction on a message in a channel that supports reactions.',
		input: reactToMessageInput,
		run: reactToMessageTool
	},
	list_rules: {
		scope: 'rules:read',
		about: 'List declarative YAML automation rules, their enabled state, and summaries.',
		input: z.object({}),
		run: listRulesTool
	},
	dry_run_rule: {
		scope: 'rules:read',
		about:
			'Validate and dry-run a YAML automation rule without making any changes or running external models.',
		input: dryRunRuleInput,
		run: dryRunRuleTool
	},
	propose_rule: {
		scope: 'rules:propose',
		write: true,
		about:
			'Propose a new or updated YAML automation rule. It waits on the task board until the user taps Apply.',
		input: proposeRuleInput,
		run: proposeRuleTool
	},
	create_rule: {
		scope: 'rules:write',
		write: true,
		about: 'Create a YAML automation rule directly (disabled by default unless enabled: true).',
		input: createRuleInput,
		run: createRuleTool
	},
	update_rule: {
		scope: 'rules:write',
		write: true,
		about: 'Update a YAML automation rule’s YAML config or enabled switch directly.',
		input: updateRuleInput,
		run: updateRuleTool
	},
	delete_rule: {
		scope: 'rules:write',
		write: true,
		destructive: true,
		about: 'Delete a YAML automation rule directly.',
		input: deleteRuleInput,
		run: deleteRuleTool
	},
	...MANAGE_TOOLS
} as const;

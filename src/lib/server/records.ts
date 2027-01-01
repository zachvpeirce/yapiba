/** Loading and saving. The owner always comes from the session, never from the browser. */
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { currentStatus } from '../rules.ts';
import type { Person, Task } from '../types.ts';
import type { Db } from './db/index.ts';
import { person, task, user } from './db/schema.ts';
import { contactNever } from './decisions.ts';
import { loadTiers } from './tiers.ts';

const id = z.string().min(1).max(100);
const short = z.string().max(500);
const date = z.coerce.date();
// Links and custom values can be long.
const long = z.string().max(2000);
const labelled = z.object({
	value: long,
	type: short.optional(),
	primary: z.boolean().optional(),
	e164: short.optional()
});

export const personSchema = z.object({
	id,
	name: z.object({
		prefix: short.optional(),
		given: short.optional(),
		middle: short.optional(),
		family: short.optional(),
		suffix: short.optional()
	}),
	nickname: short.optional(),
	phones: z.array(labelled).max(100),
	emails: z.array(labelled).max(100),
	addresses: z.array(z.object({ formatted: z.string().max(2000), type: short.optional() })).max(50),
	organizations: z
		.array(
			z.object({ name: short.optional(), title: short.optional(), department: short.optional() })
		)
		.max(50),
	urls: z.array(labelled).max(100),
	labels: z.array(short).max(200),
	birthday: z
		.object({
			month: z.number().int().min(1).max(12),
			day: z.number().int().min(1).max(31),
			year: z.number().int().min(1).max(9999).optional()
		})
		.optional(),
	googleNote: z.string().max(20_000).optional(),
	google: z.object({ resourceName: short.optional(), etag: short.optional() }).optional(),
	tier: z.string().min(1).max(40),
	about: z.string().max(2000),
	doNotContact: z.boolean().optional(),
	noReplies: z.boolean().optional(),
	keepInTouchDays: z.number().int().min(0).max(3650).optional(),
	mainNumber: short.optional(),
	archivedAt: date.optional(),
	identities: z
		.array(
			z.object({
				id,
				channel: z.string().trim().min(1).max(80),
				handle: long,
				preferred: z.boolean(),
				confirmed: z.boolean()
			})
		)
		.max(100),
	notes: z
		.array(z.object({ id, text: z.string().max(20_000), at: date, by: short.optional() }))
		.max(2000)
}) satisfies z.ZodType<Person>;

export const taskSchema = z.object({
	id,
	type: z.enum(['reply', 'follow-up', 'reach-out', 'identity', 'own', 'proposal']),
	personId: id.optional(),
	conversationId: id.optional(),
	title: short.min(1),
	reason: z.string().max(2000),
	source: z.enum(['manual', 'rule', 'agent']).optional(),
	ruleId: id.optional(),
	origin: z
		.object({
			ruleName: short,
			runId: id,
			at: date,
			messageIds: z.array(z.string().max(500)).max(5).optional(),
			aboutPerson: z.boolean().optional()
		})
		.optional(),
	dedupeKey: short.optional(),
	assignee: id,
	priority: z.enum(['High', 'Medium', 'Low']),
	since: date,
	dueOn: z.iso.date().optional(),
	opener: z.string().max(5000).optional(),
	status: z.enum(['todo', 'doing', 'done', 'wont-do']).transform(currentStatus),
	statusChangedAt: date.optional(),
	snoozedUntil: date.optional(),
	wakeOnReply: z.boolean().optional(),
	archivedAt: date.optional(),
	proposal: z
		.object({
			by: short,
			kind: z.enum(['task', 'note', 'tier', 'rule', 'local-agent', 'settings']),
			note: z.string().max(2000).optional(),
			tier: z.string().max(40).optional(),
			ruleId: id.optional(),
			ruleYaml: z.string().max(20_000).optional(),
			changeJson: z.string().max(200_000).optional()
		})
		.optional()
}) satisfies z.ZodType<Task>;

const KINDS = {
	person: { table: person, schema: personSchema },
	task: { table: task, schema: taskSchema }
};
export type Kind = keyof typeof KINDS;

export const changeSchema = z.object({
	kind: z.enum(['person', 'task']),
	/** The version the browser last saw; 0 for something new. */
	version: z.number().int().min(0),
	record: z.looseObject({ id })
});
export type Change = z.infer<typeof changeSchema>;

export type Result = { kind: Kind; id: string } & (
	{ ok: true; version: number } | { ok: false; why: 'conflict' | 'invalid' }
);

export type RecordSavedEvent = {
	db: Db;
	ownerId: string;
	kind: Kind;
	id: string;
	created: boolean;
	previousStatus?: string;
	record: Person | Task;
};

type RecordListener = (event: RecordSavedEvent) => void;
const recordListeners = new Set<RecordListener>();

/** Registers a non-blocking listener notified when non-automation record saves succeed. */
export function onRecordSaved(listener: RecordListener): () => void {
	recordListeners.add(listener);
	return () => void recordListeners.delete(listener);
}

async function saveOne(
	db: Db,
	ownerId: string,
	change: Change,
	fromAutomation: boolean
): Promise<Result> {
	const { kind, version } = change;
	const { table, schema } = KINDS[kind];
	const at = { kind, id: change.record.id };
	const parsed = schema.safeParse(change.record);
	if (!parsed.success) return { ...at, ok: false, why: 'invalid' };

	// What the record was before, to notice reply-setting or task-status changes.
	const [was] =
		version > 0
			? await db
					.select({ data: table.data })
					.from(table)
					.where(and(eq(table.ownerId, ownerId), eq(table.id, at.id)))
			: [];

	// A tier has to be one of yours. One already on the record is let through, so a save of
	// anything else is never refused over it.
	if (kind === 'person') {
		const { tier } = parsed.data as Person;
		if (tier !== (was?.data as Person | undefined)?.tier) {
			const { tiers } = await loadTiers(db, ownerId);
			if (!tiers.some((t) => t.name === tier)) return { ...at, ok: false, why: 'invalid' };
		}
	}

	const rows =
		version === 0
			? await db
					.insert(table)
					.values({ ownerId, id: at.id, data: parsed.data })
					.onConflictDoNothing()
					.returning({ version: table.version })
			: await db
					.update(table)
					.set({ data: parsed.data, version: version + 1, updatedAt: sql`now()` })
					.where(and(eq(table.ownerId, ownerId), eq(table.id, at.id), eq(table.version, version)))
					.returning({ version: table.version });

	if (!rows.length) return { ...at, ok: false, why: 'conflict' };
	if (kind === 'person' && was) {
		const never = !!(parsed.data as { noReplies?: boolean }).noReplies;
		if (never !== !!(was.data as { noReplies?: boolean }).noReplies) {
			await contactNever(db, ownerId, at.id, never);
		}
	}
	if (!fromAutomation && recordListeners.size) {
		const previousStatus =
			kind === 'task' && was ? (was.data as { status?: string }).status : undefined;
		for (const listener of recordListeners) {
			try {
				listener({
					db,
					ownerId,
					kind,
					id: at.id,
					created: version === 0,
					previousStatus,
					record: parsed.data as Person | Task
				});
			} catch {
				// Listeners must never break a user's save.
			}
		}
	}
	return { ...at, ok: true, version: rows[0].version };
}

export async function save(
	db: Db,
	ownerId: string,
	changes: Change[],
	options: { fromAutomation?: boolean } = {}
): Promise<Result[]> {
	const results: Result[] = [];
	for (const change of changes) {
		results.push(await saveOne(db, ownerId, change, !!options.fromAutomation));
	}
	return results;
}

export async function load(db: Db, ownerId: string) {
	const versions: Record<string, number> = {};
	async function read<T>(kind: Kind, schema: z.ZodType<T>): Promise<T[]> {
		const { table } = KINDS[kind];
		const rows = await db
			.select()
			.from(table)
			.where(eq(table.ownerId, ownerId))
			.orderBy(table.createdAt, table.id);
		return rows.map((row) => {
			versions[`${kind}:${row.id}`] = row.version;
			return schema.parse(row.data);
		});
	}
	const people: Person[] = await read('person', personSchema);
	const tasks: Task[] = await read('task', taskSchema);
	return { people, tasks, versions };
}

export async function ensureUser(db: Db, who: { id: string; name: string; email: string }) {
	await db.insert(user).values(who).onConflictDoNothing();
}

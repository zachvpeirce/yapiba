import { afterEach, describe, expect, it } from 'vitest';
import { emptyContact, splitName } from '../contact.ts';
import { defaultGeneral, general, setGeneral } from '../general.ts';
import { DEFAULT_TIERS } from '../tiers.ts';
import type { Person, Task } from '../types.ts';
import { createRule, listRules } from './automations/store.ts';
import { BackupError, exportBackup, importBackup } from './backup.ts';
import { openDb, type Db } from './db/index.ts';
import {
	beeperConnection,
	channelIdentity,
	channelSetting,
	localAgent,
	message,
	modelProvider
} from './db/schema.ts';
import { saveGeneral } from './general.ts';
import { ensureUser, load, onRecordSaved, save } from './records.ts';
import { loadTiers, saveTiers } from './tiers.ts';

const me = 'owner';
const NOW = new Date('2026-12-01T12:00:00Z');

async function fresh(): Promise<Db> {
	const db = await openDb({});
	await ensureUser(db, { id: me, name: 'Owner', email: 'owner@example.com' });
	return db;
}

const person = (id: string, name: string, extra: Partial<Person> = {}): Person => ({
	...emptyContact(),
	id,
	name: splitName(name),
	tier: 'Friend',
	about: '',
	identities: [],
	notes: [{ id: 'n', text: 'Likes tea', at: NOW }],
	...extra
});

const task: Task = {
	id: 't1',
	type: 'own',
	personId: 'alex',
	title: 'Call Alex',
	reason: '',
	assignee: 'me',
	priority: 'Low',
	since: NOW,
	status: 'todo'
};

const chat = (id: string, normalised: string, contactId: string | null) => ({
	ownerId: me,
	id,
	channel: 'SMS',
	handle: normalised,
	normalised,
	contactId,
	confirmed: !!contactId
});

const rule = `name: Note new people
on:
  kind: person.created
steps:
  - action: task.create
    taskType: own
    title: Say hello
`;

async function filled() {
	const db = await fresh();
	const tiers = {
		...DEFAULT_TIERS,
		tiers: DEFAULT_TIERS.tiers.map((t) => (t.name === 'Friend' ? { ...t, name: 'Pal' } : t)),
		added: 'Pal'
	};
	await saveTiers(db, me, tiers, { Friend: 'Pal' });
	await save(db, me, [
		{ kind: 'person', version: 0, record: person('alex', 'Alex Rivera', { tier: 'Pal' }) },
		{ kind: 'task', version: 0, record: task }
	]);
	await db.insert(channelIdentity).values(chat('c1', '+15555550101', 'alex'));
	// A sender never linked is only something seen in messages: it stays out.
	await db.insert(channelIdentity).values(chat('c2', '+15555550199', null));
	await db.insert(message).values({
		ownerId: me,
		conversationId: 'x',
		id: 'm',
		at: NOW,
		text: 'secret-message-text'
	});
	await db.insert(beeperConnection).values({ ownerId: me, accessToken: 'secret-token' });
	await db.insert(modelProvider).values({
		ownerId: me,
		id: 'p',
		name: 'Home',
		kind: 'openai-chat',
		baseUrl: 'http://user:secret-password@localhost:11434/v1?key=secret-query',
		apiKey: 'secret-key',
		keyHint: 'secret-hint',
		allowExternalPrivateData: true
	});
	await db.insert(localAgent).values({
		ownerId: me,
		id: 'a',
		slug: 'drafter',
		name: 'Drafter',
		kind: 'prompt',
		providerId: 'p',
		contextConfig: {
			includeProfile: true,
			includeNotes: false,
			notesLimit: 0,
			includeMessages: false,
			messagesLimit: 0,
			includeTasks: false,
			includeHistoryStats: false
		}
	});
	await db.insert(channelSetting).values({ ownerId: me, channel: 'SMS', enabled: false });
	await createRule(db, me, { id: 'r', yaml: rule, enabled: true });
	await saveGeneral(db, me, { timeZone: 'Asia/Tokyo', phoneCountry: 'JP', calmCounts: false });
	return db;
}

afterEach(() => setGeneral(defaultGeneral()));

describe('backup', () => {
	it('round-trips into an empty install', async () => {
		const made = await exportBackup(await filled(), me, NOW);
		const file = JSON.stringify(made);
		setGeneral(defaultGeneral());

		const other = await fresh();
		let heard = 0;
		const stop = onRecordSaved(() => heard++);
		const restored = await importBackup(other, me, file);
		stop();

		expect(JSON.stringify(await exportBackup(other, me, NOW))).toBe(file);
		expect(restored.people).toEqual({ added: 1, kept: 0, unreadable: 0 });
		expect(restored.linkedChats.added).toBe(1);
		expect(general()).toMatchObject({ timeZone: 'Asia/Tokyo', calmCounts: false });
		// Nothing is set off by restoring.
		expect(heard).toBe(0);
		expect((await listRules(other, me))[0].enabled).toBe(false);
		const [provider] = await other.select().from(modelProvider);
		expect(provider).toMatchObject({ apiKey: null, allowExternalPrivateData: false });
	});

	it('holds no messages, tokens or keys', async () => {
		const file = JSON.stringify(await exportBackup(await filled(), me));
		expect(file).not.toContain('secret');
		expect(file).not.toContain('+15555550199');
	});

	it('leaves what is already here, and keeps a tier still in use', async () => {
		const file = JSON.stringify(await exportBackup(await filled(), me));
		const db = await fresh();
		await save(db, me, [
			{ kind: 'person', version: 0, record: person('alex', 'Alex Newer') },
			{ kind: 'person', version: 0, record: person('sam', 'Sam Okafor') }
		]);
		await db.insert(channelIdentity).values(chat('mine', '+15555550101', 'sam'));

		const restored = await importBackup(db, me, file);
		expect(restored.people).toEqual({ added: 0, kept: 1, unreadable: 0 });
		expect(restored.linkedChats).toEqual({ added: 0, kept: 1, unreadable: 0 });
		expect((await load(db, me)).people.map((p) => p.name.family)).toContain('Newer');
		const names = (await loadTiers(db, me)).tiers.map((t) => t.name);
		expect(names).toContain('Pal');
		expect(names).toContain('Friend');
	});

	it('refuses another file, and counts an entry it cannot read', async () => {
		const db = await fresh();
		for (const bad of ['not json', '{}', '{"format":"yapiba-backup","version":99}']) {
			await expect(importBackup(db, me, bad)).rejects.toThrow(BackupError);
		}
		const restored = await importBackup(
			db,
			me,
			JSON.stringify({
				format: 'yapiba-backup',
				version: 1,
				people: [{ id: 'x' }, person('a', 'A')],
				rules: [{ id: 'r', yaml: 'nonsense', sortOrder: 0 }]
			})
		);
		expect(restored.people).toEqual({ added: 1, kept: 0, unreadable: 1 });
		expect(restored.rules.unreadable).toBe(1);
	});
});

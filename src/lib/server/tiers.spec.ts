import { describe, expect, it } from 'vitest';

import { emptyContact } from '../contact.ts';
import { DEFAULT_TIERS } from '../tiers.ts';
import { createRule, getRule, listRules } from './automations/store.ts';
import { openDb } from './db/index.ts';
import { tierSetting } from './db/schema.ts';
import { ensureUser, load, save } from './records.ts';
import { loadTiers, renameInRule, saveTiers, TierError } from './tiers.ts';

describe('renaming a tier inside a rule', () => {
	const yaml = `name: Sort
# keep this comment
on:
  kind: message.received
when:
  tiers: [Dormant, Close]
  expr: person.tier == "Dormant" && person.name != 'Dormant Dan'
steps:
  - action: person.update
    tier: Dormant
  - action: task.create
    taskType: own
    title: "Dormant"
`;

	it('changes tier fields and quoted names in conditions, and nothing else', () => {
		const next = renameInRule(yaml, { Dormant: 'Resting' });
		expect(next).toContain('# keep this comment');
		expect(next).toContain('tiers: [ Resting, Close ]');
		expect(next).toContain('person.tier == "Resting" && person.name != \'Dormant Dan\'');
		expect(next).toContain('tier: Resting');
		expect(next).toContain('title: "Dormant"');
	});

	it('renames the tiers a rule gives days to, including an older rule’s', () => {
		const byTier = 'on:\n  kind: contact.quiet\n  byTier:\n    Friend: 45\n';
		expect(renameInRule(byTier, { Friend: 'Pal' })).toContain('Pal: 45');
		const older = 'on:\n  kind: contact.quiet\n  useTierDefault: true\n';
		const next = renameInRule(older, { Friend: 'Pal' });
		expect(next).toContain('byTier:');
		expect(next).toContain('Pal: 60');
		expect(next).not.toContain('useTierDefault');
	});

	it('swaps two names in one pass', () => {
		const next = renameInRule(yaml, { Dormant: 'Close', Close: 'Dormant' });
		expect(next).toContain('tiers: [ Close, Dormant ]');
		expect(next).toContain('person.tier == "Close"');
	});

	it('leaves a rule that names none of them exactly as it was', () => {
		expect(renameInRule(yaml, { Friend: 'Pal' })).toBe(yaml);
	});
});

const OWNER = { id: 'owner-1', name: 'Owner', email: 'owner@example.com' };

const someone = (id: string, tier: string) => ({
	...emptyContact(),
	id,
	name: { given: id },
	tier,
	about: '',
	identities: [],
	notes: []
});

/** The built-in list with one tier renamed. */
const renamed = (from: string, to: string) => ({
	...DEFAULT_TIERS,
	tiers: DEFAULT_TIERS.tiers.map((t) => (t.name === from ? { ...t, name: to } : t)),
	imported: DEFAULT_TIERS.imported === from ? to : DEFAULT_TIERS.imported,
	added: DEFAULT_TIERS.added === from ? to : DEFAULT_TIERS.added
});

async function setup() {
	const db = await openDb({});
	await ensureUser(db, OWNER);
	await save(db, OWNER.id, [{ kind: 'person', version: 0, record: someone('p1', 'Friend') }]);
	await createRule(db, OWNER.id, {
		id: 'r1',
		yaml: 'name: R\non:\n  kind: message.sent\nwhen:\n  tiers: [Friend]\nsteps:\n  - action: stop\n'
	});
	return db;
}

describe('saving tiers', () => {
	it('starts with the built-in list', async () => {
		const db = await setup();
		expect(await loadTiers(db, OWNER.id)).toEqual(DEFAULT_TIERS);
	});

	it('moves people and rules along with a renamed tier', async () => {
		const db = await setup();
		const done = await saveTiers(db, OWNER.id, renamed('Friend', 'Pal'), { Friend: 'Pal' });
		expect(done).toMatchObject({ movedPeople: 1, changedRules: 1 });
		const after = await load(db, OWNER.id);
		expect(after.people[0].tier).toBe('Pal');
		expect(after.versions['person:p1']).toBe(2);
		expect((await getRule(db, OWNER.id, 'r1'))?.yaml).toContain('Pal');
	});

	it('refuses to drop a tier without saying where its people go', async () => {
		const db = await setup();
		await expect(saveTiers(db, OWNER.id, renamed('Friend', 'Pal'))).rejects.toThrow(TierError);
		expect(await loadTiers(db, OWNER.id)).toEqual(DEFAULT_TIERS);
	});

	it('only lets a person into a tier you have', async () => {
		const db = await setup();
		const [bad] = await save(db, OWNER.id, [
			{ kind: 'person', version: 1, record: someone('p1', 'Bestie') }
		]);
		expect(bad).toMatchObject({ ok: false, why: 'invalid' });
		await expect(
			createRule(db, OWNER.id, {
				yaml: 'name: R\non:\n  kind: message.sent\nwhen:\n  tiers: [Bestie]\nsteps:\n  - action: stop\n'
			})
		).rejects.toThrow('There is no tier called');
	});
});

describe('the old priority alerts box', () => {
	it('becomes one rule with the same tiers, once', async () => {
		const db = await setup();
		const saved = {
			...DEFAULT_TIERS,
			tiers: DEFAULT_TIERS.tiers.map((t) => ({
				...t,
				alerts: ['Inner circle', 'Close'].includes(t.name)
			}))
		};
		await db
			.insert(tierSetting)
			.values({ ownerId: OWNER.id, data: saved })
			.onConflictDoUpdate({
				target: tierSetting.ownerId,
				set: { data: saved }
			});
		expect((await loadTiers(db, OWNER.id)).tiers.map((t) => t.name)).toEqual(
			DEFAULT_TIERS.tiers.map((t) => t.name)
		);
		await loadTiers(db, OWNER.id);
		const rules = (await listRules(db, OWNER.id)).filter((r) => r.name === 'Priority people');
		expect(rules).toHaveLength(1);
		expect(rules[0].enabled).toBe(true);
		expect(rules[0].yaml).toContain('"Inner circle"');
		expect(rules[0].yaml).toContain('priority: true');
		const [row] = await db.select().from(tierSetting);
		expect(JSON.stringify(row.data)).not.toContain('alerts');
	});
});

import { afterEach, expect, it, vi } from 'vitest';
import { defaultGeneral, setGeneral } from '../../general.ts';
import { openDb } from '../db/index.ts';
import { saveGeneral } from '../general.ts';
import { ensureUser } from '../records.ts';
import { step } from './general.ts';

afterEach(() => {
	vi.unstubAllEnvs();
	setGeneral(defaultGeneral());
});

it('is done once a zone or country is chosen, or the server has a zone', async () => {
	const db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'Owner', email: 'owner@example.com' });
	vi.stubEnv('TZ', '');
	expect(await step(db, 'me')).toMatchObject({ id: 'general', done: false, optional: true });

	// A setting that says nothing about place does not count.
	await saveGeneral(db, 'me', { calmCounts: false });
	expect((await step(db, 'me')).done).toBe(false);

	vi.stubEnv('TZ', 'Europe/Paris');
	expect((await step(db, 'me')).done).toBe(true);
	vi.stubEnv('TZ', '');
	await saveGeneral(db, 'me', { phoneCountry: 'FR' });
	expect((await step(db, 'me')).done).toBe(true);
});

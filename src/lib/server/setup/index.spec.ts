import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, it, vi } from 'vitest';
import { openDb, type Db } from '../db/index.ts';
import { connectAddress } from '../beeper/connect.ts';
import { gvAccount, standin } from '../beeper/standin.ts';
import { modelProvider } from '../db/schema.ts';
import { saveGeneral } from '../general.ts';
import { ensureUser, save } from '../records.ts';
import { sample } from '../../sample.ts';
import { setupSteps, type SetupArea } from './index.ts';

const area = (id: string): SetupArea => ({
	step: async () => ({ id, title: id, done: false, href: '', optional: false })
});

it('starts an empty install with only the account done', async () => {
	// A time zone given to the server counts as the basics being done.
	vi.stubEnv('TZ', '');
	const db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'me', email: 'me@example.com' });
	const done = async () =>
		(await setupSteps(db, 'me')).filter((step) => step.done).map((step) => step.id);
	expect(await done()).toEqual(['account']);

	await saveGeneral(db, 'me', { timeZone: 'Europe/Paris' });
	await save(db, 'me', [{ kind: 'person', version: 0, record: sample().people[0] }]);
	await db.insert(modelProvider).values({
		ownerId: 'me',
		id: 'local',
		name: 'Local',
		kind: 'openai-chat',
		baseUrl: 'http://127.0.0.1:1/v1'
	});
	expect(await done()).toEqual(['account', 'general', 'contacts', 'automations']);
});

it('has messages once the pretend Beeper is connected', async () => {
	const server = standin({ accounts: [gvAccount], chats: [], messages: {} }).serve(0, 'made-up');
	if (!server.listening) await once(server, 'listening');
	const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
	const db = await openDb({});
	await ensureUser(db, { id: 'me', name: 'me', email: 'me@example.com' });
	await connectAddress(db, 'me', address, 'made-up', {
		YAP_ENCRYPTION_KEY: 'fake-encryption-key-alpha-0123456789'
	});
	const steps = await setupSteps(db, 'me');
	server.close();
	expect(steps.find((step) => step.id === 'messages')?.done).toBe(true);
});

it('offers Matrix inside the messages step, done by either', async () => {
	const matrix: SetupArea = {
		step: async () => ({ id: 'matrix', title: 'Matrix', done: true, href: '/m', optional: true })
	};
	const steps = await setupSteps({} as Db, 'me', { matrix, messages: area('messages') });
	expect(steps).toMatchObject([
		{ id: 'messages', done: true, also: { title: 'Matrix', href: '/m' } }
	]);
});

it('puts the steps in the order of setup, unknown ones last', async () => {
	const areas = Object.fromEntries(
		['extra', 'contacts', 'account', 'messages'].map((name) => [name, area(name)])
	);
	const steps = await setupSteps({} as Db, 'me', areas);
	expect(steps.map((step) => step.id)).toEqual(['account', 'messages', 'contacts', 'extra']);
});

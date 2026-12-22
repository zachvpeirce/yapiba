import { describe, expect, it } from 'vitest';
import { BeeperError } from '../beeper/api.ts';
import { gvAccount, gvChat, history, standin } from '../beeper/standin.ts';
import { activeBackend } from './active.ts';
import { beeper, beeperReader, messageOf } from './beeper.ts';
import { BackendError, type MessageBackend } from './index.ts';

const alex = gvChat('15555550101', 'Alex R');
const pretend = () => ({
	accounts: [
		{ ...gvAccount, status: 'connected' },
		{ accountID: 'own', network: 'Beeper' }
	],
	chats: [alex],
	messages: { [alex.id]: history(alex, 5, new Date('2026-12-07T18:00:00Z')) }
});

describe('Beeper as a backend', () => {
	it('lists only the accounts it reads, with how they are doing', async () => {
		const reader = beeperReader(standin(pretend()).api);
		expect(await reader.accounts()).toEqual([
			{
				accountId: 'gv',
				network: 'Google Voice',
				channel: 'Google Voice',
				state: 'ok',
				status: 'connected'
			}
		]);
		expect(await reader.health()).toMatchObject({
			state: 'ok',
			accounts: [{ text: 'Connected.' }]
		});
	});

	it('pages back through a chat', async () => {
		const reader = beeperReader(standin(pretend(), 3).api);
		const [chat] = (await reader.chats()).chats;
		expect(chat).toMatchObject({ accountId: 'gv', participants: [{ isSelf: true }, {}] });
		const newest = await reader.messages(chat.id);
		expect(newest.more).toBe(true);
		const before = await reader.messages(chat.id, newest.older);
		expect(before.more).toBe(false);
		expect([...newest.messages, ...before.messages]).toHaveLength(5);
	});

	it('hands over plain text, once decoded', () => {
		const found = messageOf({
			id: 'm',
			timestamp: '2026-12-07T18:00:00Z',
			text: 'a &amp;lt; b\0 &quot;so&quot;',
			reactions: [{ reactionKey: '👍', participantID: 'them' }, {}]
		});
		expect(found.text).toBe('a &lt; b "so"');
		expect(found.reactions).toEqual([{ key: '👍', senderId: 'them' }]);
	});

	it('says why it is not answering without throwing', async () => {
		const api = standin(pretend()).api;
		api.accounts = async () => {
			throw new BeeperError('Beeper did not answer.', true, 'down');
		};
		const reader = beeperReader(api);
		expect(await reader.health()).toMatchObject({ state: 'down', accounts: [] });
		await expect(reader.accounts()).rejects.toBeInstanceOf(BackendError);
	});

	it('owns every stored chat but practice and Matrix ones', () => {
		expect(beeper.owns('gv')).toBe(true);
		expect(beeper.owns('practice')).toBe(false);
		expect(beeper.owns('matrix:whatsapp')).toBe(false);
	});

	it('uses the first backend that is connected, else Beeper', async () => {
		const of = (connected: boolean) =>
			({ connected: async () => connected }) as unknown as MessageBackend;
		const [matrix, last] = [of(true), of(true)];
		const unchosen = async () => undefined;
		const pick = (backends: MessageBackend[]) =>
			activeBackend({} as never, 'me', backends, unchosen);
		expect(await pick([matrix, last])).toBe(matrix);
		const off = of(false);
		expect(await pick([off, last])).toBe(last);
		expect(await pick([last, off])).toBe(last);
		const neither = of(false);
		expect(await pick([off, neither])).toBe(neither);
	});
});

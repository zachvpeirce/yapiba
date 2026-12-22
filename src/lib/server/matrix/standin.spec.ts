import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ghost, matrixStandin, ME, text } from './standin.ts';

let server: Awaited<ReturnType<typeof matrixStandin>>;
beforeAll(async () => {
	server = await matrixStandin();
});
afterAll(() => server.close());

async function call(path: string, init: RequestInit = {}, token = server.token) {
	const response = await fetch(`${server.url}/_matrix/client${path}`, {
		...init,
		headers: { authorization: `Bearer ${token}` }
	});
	return { status: response.status, body: await response.json() };
}
const room = () => encodeURIComponent(server.pretend.rooms[0].id);
const send = (txn: string) =>
	call(`/v3/rooms/${room()}/send/m.room.message/${txn}`, {
		method: 'PUT',
		body: JSON.stringify({ msgtype: 'm.text', body: 'Made-up reply' })
	});

describe('the pretend Matrix server', () => {
	it('refuses a wrong token', async () => {
		expect((await call('/v3/joined_rooms', {}, 'wrong')).status).toBe(401);
	});

	it('pages back through a room, newest first', async () => {
		const newest = await call(`/v3/rooms/${room()}/messages?dir=b&limit=1`);
		expect(newest.body.chunk[0].sender).toBe(ghost('15555550101'));
		const older = await call(`/v3/rooms/${room()}/messages?dir=b&limit=1&from=${newest.body.end}`);
		expect(older.body.chunk[0].sender).toBe(ME);
		expect(older.body.end).toBeUndefined();
	});

	it('takes one message for one transaction, however often it is put', async () => {
		const [first, again] = [await send('one'), await send('one')];
		expect(again.body.event_id).toBe(first.body.event_id);
		expect(server.sent).toHaveLength(1);
	});

	it('can take a message and then lose the answer', async () => {
		server.behaviour.dropSend = true;
		await expect(send('two')).rejects.toThrow();
		server.behaviour.dropSend = false;
		expect(server.sent).toHaveLength(2);
	});

	it('wakes a waiting sync when something arrives', async () => {
		const { body: first } = await call('/v3/sync?timeout=0');
		const waiting = call(`/v3/sync?since=${first.next_batch}&timeout=5000`);
		const added = text(ghost('15555550101'), 'Made-up news', new Date());
		setTimeout(() => server.arrive(server.pretend.rooms[0].id, added), 20);
		const { body } = await waiting;
		expect(body.rooms.join[server.pretend.rooms[0].id].timeline.events).toEqual([added]);
	});
});

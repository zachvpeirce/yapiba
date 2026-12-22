import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SignInError, signIn, type Step } from './provision.ts';
import { matrixStandin } from './standin.ts';

let server: Awaited<ReturnType<typeof matrixStandin>>;
beforeEach(async () => {
	server = await matrixStandin();
});
afterEach(() => server.close());

const bridges = (secret = server.provisioningSecret) =>
	signIn({
		url: server.url,
		token: server.token,
		bridges: [{ network: 'whatsapp', url: server.url }],
		secret
	});
const submit = (from: Step, fields: Record<string, string> = {}) =>
	bridges().submit('whatsapp', { ...from }, fields);

describe('signing a bridge in', () => {
	it('lists each bridge with who is signed in and the ways in', async () => {
		expect(await bridges().status()).toMatchObject([
			{
				network: 'whatsapp',
				name: 'WhatsApp',
				reachable: true,
				logins: [{ id: '100', state: 'CONNECTED' }],
				flows: [{ id: 'qr' }, { id: 'phone' }, { id: 'cookies' }]
			}
		]);
		expect(await bridges('wrong').status()).toMatchObject([{ reachable: false, logins: [] }]);
	});

	it('shows a QR code, and finishes once it is scanned', async () => {
		const qr = await bridges().start('whatsapp', 'qr');
		expect(qr).toMatchObject({ type: 'display_and_wait', show: 'qr', data: 'made-up-qr-data' });
		const finished = submit(qr);
		const scanning = setInterval(() => server.scan(), 20);
		await expect(finished).resolves.toMatchObject({ type: 'complete' });
		clearInterval(scanning);
	});

	it('takes a phone number and gives a pairing code, saying what was wrong', async () => {
		const ask = await bridges().start('whatsapp', 'phone');
		await expect(submit(ask, { phone_number: '555' })).rejects.toThrow(
			'Use the international format.'
		);
		const code = await submit(ask, { phone_number: '+15555550101' });
		expect(code).toMatchObject({ show: 'code', data: 'MADE-UP1', process: 'process-1' });
		expect(server.typed).toEqual([{ phone_number: '+15555550101' }]);
	});

	it('passes cookies straight through', async () => {
		const ask = await bridges().start('whatsapp', 'cookies');
		expect(ask).toMatchObject({ url: 'https://example.com/', fields: [{ name: 'session' }] });
		expect(await submit(ask, { session: 'made-up' })).toMatchObject({ type: 'complete' });
	});

	it('signs out, and refuses ids that would change the address', async () => {
		await bridges().signOut('whatsapp', '100');
		expect((await bridges().status())[0].logins).toEqual([]);
		await expect(bridges().start('whatsapp', '../x')).rejects.toBeInstanceOf(SignInError);
		await expect(bridges().start('signal', 'qr')).rejects.toBeInstanceOf(SignInError);
	});
});

import { describe, expect, it } from 'vitest';
import { beeperApi } from './api.ts';
import { parseAddress, reach } from './address.ts';
import { beeperSender } from './send.ts';

const to =
	(...ips: string[]) =>
	async () =>
		ips;

describe('where Beeper may be', () => {
	it('takes an address as typed, and nothing with more in it', () => {
		expect(parseAddress(' beeper:23374 ')).toBe('http://beeper:23374');
		expect(parseAddress('https://Beeper.Example.com/')).toBe('https://beeper.example.com');
		for (const bad of ['', 'ftp://x', 'http://me:pw@x', 'http://x/v1', 'http://x?a=1', 'x y']) {
			expect(parseAddress(bad)).toBeUndefined();
		}
	});

	it('allows this computer and private networks, however the number is written', async () => {
		for (const ok of [
			'127.0.0.1',
			'2130706433',
			'10.2.3.4',
			'172.31.0.1',
			'192.168.1.9',
			'100.100.1.1',
			'[::1]',
			'[fd00::1]',
			'[::ffff:192.168.0.2]'
		]) {
			expect(await reach(`http://${ok}:23373`, {}), ok).toBe('ok');
		}
	});

	it('refuses everywhere else', async () => {
		for (const bad of [
			'8.8.8.8',
			'172.32.0.1',
			'169.254.169.254',
			'0.0.0.0',
			'[::ffff:8.8.8.8]',
			'[fe80::1]',
			'[2606:4700::1111]'
		]) {
			expect(await reach(`http://${bad}`, {}), bad).toBe('refused');
		}
	});

	it('looks a name up, and refuses if any answer is public', async () => {
		expect(await reach('http://beeper', {}, to('172.18.0.3'))).toBe('ok');
		expect(await reach('http://beeper', {}, to('10.0.0.1', '93.184.216.34'))).toBe('refused');
		expect(await reach('http://beeper', {}, to())).toBe('unknown');
		const none = async () => {
			throw new Error('ENOTFOUND');
		};
		expect(await reach('http://beeper', {}, none)).toBe('unknown');
	});

	it('allows the host named in BEEPER_URL, and only that one', async () => {
		const env = { BEEPER_URL: 'https://beeper.example.com' };
		const away = to('93.184.216.34');
		expect(await reach('https://beeper.example.com:8443', env, away)).toBe('ok');
		expect(await reach('https://other.example.com', env, away)).toBe('refused');
	});

	it('sends no token to a refused address', async () => {
		await expect(beeperApi('made-up', 'http://8.8.8.8').accounts()).rejects.toThrow('BEEPER_URL');
		await expect(beeperSender('made-up', 'http://8.8.8.8').send('c', 'hi')).rejects.toMatchObject({
			notSent: true
		});
	});
});

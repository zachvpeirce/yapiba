import { describe, expect, it } from 'vitest';
import {
	capabilitiesOf,
	channelForAccount,
	channelsFromAccounts,
	DEFAULT_CAPABILITIES,
	isValidChannelName,
	supportsReactions,
	supportsReceipts,
	supportsReplies
} from './channels.ts';

describe('dynamic channels from server accounts', () => {
	it('maps known networks and bridge aliases to canonical channel names', () => {
		expect(channelForAccount({ network: 'whatsapp' })).toBe('WhatsApp');
		expect(channelForAccount({ network: 'Facebook' })).toBe('Messenger');
		expect(channelForAccount({ network: 'Facebook Messenger' })).toBe('Messenger');
		expect(channelForAccount({ network: 'Google Voice' })).toBe('Google Voice');
		expect(channelForAccount({ bridge: { type: 'gvoice' } })).toBe('Google Voice');
		expect(channelForAccount({ network: 'Signal' })).toBe('Signal');
		expect(channelForAccount({ network: 'Twitter' })).toBe('X');
	});

	it('knows Line and LinkedIn, and does not guess what Line can do', () => {
		expect(channelForAccount({ network: 'LINE' })).toBe('Line');
		expect(channelForAccount({ bridge: { type: 'line' } })).toBe('Line');
		expect(channelForAccount({ network: 'LinkedIn' })).toBe('LinkedIn');
		expect(capabilitiesOf('Line')).toEqual(DEFAULT_CAPABILITIES);
		expect(supportsReplies('Line')).toBe(false);
		expect(channelsFromAccounts([{ network: 'LINE' }, { network: 'LinkedIn' }])).toEqual([
			'Line',
			'LinkedIn'
		]);
	});

	it('skips Beeper internal accounts', () => {
		expect(channelForAccount({ network: 'Beeper' })).toBeUndefined();
		expect(channelForAccount({ bridge: { type: 'hungryserv' } })).toBeUndefined();
	});

	it('falls back safely to the server label for unknown networks', () => {
		expect(channelForAccount({ network: 'Zulip' })).toBe('Zulip');
		expect(channelForAccount({ bridge: { type: 'matrix-custom' } })).toBe('matrix-custom');
		expect(channelForAccount({ network: '  RocketChat\u0000  ' })).toBe('RocketChat');
		expect(channelForAccount({})).toBeUndefined();
	});

	it('deduplicates accounts into an ordered channel list', () => {
		expect(
			channelsFromAccounts([
				{ network: 'Beeper' },
				{ network: 'WhatsApp' },
				{ network: 'WhatsApp' },
				{ network: 'Facebook' },
				{ network: 'Zulip' }
			])
		).toEqual(['WhatsApp', 'Messenger', 'Zulip']);
	});

	it('reports known network capabilities and defaults unknown networks to false', () => {
		expect(capabilitiesOf('WhatsApp')).toEqual({
			receipts: true,
			replies: true,
			reactions: true,
			voiceNotes: false
		});
		expect(capabilitiesOf('Google Voice')).toEqual({
			receipts: false,
			replies: false,
			reactions: false,
			voiceNotes: false
		});
		expect(capabilitiesOf('Slack')).toEqual({
			receipts: false,
			replies: true,
			reactions: true,
			voiceNotes: false
		});
		expect(capabilitiesOf('Zulip')).toEqual(DEFAULT_CAPABILITIES);
		expect(supportsReceipts('Zulip')).toBe(false);
		expect(supportsReplies('Zulip')).toBe(false);
		expect(supportsReactions('Zulip')).toBe(false);
		expect(supportsReceipts(undefined)).toBe(false);
	});

	it('validates channel names', () => {
		expect(isValidChannelName('WhatsApp')).toBe(true);
		expect(isValidChannelName('Custom Network')).toBe(true);
		expect(isValidChannelName('')).toBe(false);
		expect(isValidChannelName('   ')).toBe(false);
		expect(isValidChannelName('bad\x00name')).toBe(false);
	});
});

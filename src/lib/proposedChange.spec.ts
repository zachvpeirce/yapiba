import { describe, expect, it } from 'vitest';
import { changedElsewhere } from './alerts.ts';
import { agentRows, settingsRows, type CurrentSettings } from './proposedChange.ts';

describe('a proposed change', () => {
	const agents = [{ id: 'a', temperature: 0.2, contextConfig: { messagesLimit: 12 } }];

	it('shows every field it names, before and after', () => {
		expect(
			agentRows({ agentId: 'a', set: { temperature: 1, messagesLimit: 30 } }, agents, [])
		).toEqual([
			{ label: 'Temperature', before: '0.2', after: '1' },
			{ label: 'Messages limit', before: '12', after: '30' }
		]);
		expect(agentRows({ set: { endpointId: 'e' } }, [], [{ id: 'e', name: 'Home' }])).toEqual([
			{ label: 'Endpoint', after: 'Home' }
		]);
		expect(agentRows({ agentId: 'gone', set: {} }, agents, [])).toBeUndefined();
	});

	it('shows device preferences by name, and nothing when the device has gone', () => {
		const now: CurrentSettings = {
			general: {},
			tiers: { tiers: [], imported: '', added: '' },
			notifications: [{ deviceId: 'd', name: 'Phone', prefs: { quietHours: true } }]
		};
		const change = (deviceId: string) => ({
			notifications: [{ deviceId, prefs: { quietHours: false } }]
		});
		expect(settingsRows(change('d'), now)).toEqual([
			{ label: 'Phone: Quiet hours', before: 'On', after: 'Off' }
		]);
		expect(settingsRows(change('x'), now)).toBeUndefined();
	});

	it('finds what was changed on the server since a screen last sent its choices', () => {
		expect(
			changedElsewhere({ scope: 'all', quietHours: true }, { scope: 'direct', quietHours: true })
		).toEqual({ scope: 'all' });
	});
});

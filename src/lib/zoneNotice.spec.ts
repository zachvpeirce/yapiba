import { describe, expect, it } from 'vitest';
import { zoneCity, zoneNotice } from './zoneNotice.ts';

const winter = new Date('2026-01-15T12:00:00Z');
const summer = new Date('2026-07-15T12:00:00Z');

describe('zoneNotice', () => {
	it('speaks up when the clocks differ', () => {
		expect(zoneNotice('Europe/London', 'America/New_York', null, winter).show).toBe(true);
	});

	it('says nothing for the same clock under another name', () => {
		expect(zoneNotice('Asia/Calcutta', 'Asia/Kolkata', null, winter).show).toBe(false);
	});

	it('follows the clocks through the year', () => {
		expect(zoneNotice('Europe/London', 'UTC', null, winter).show).toBe(false);
		expect(zoneNotice('Europe/London', 'UTC', null, summer).show).toBe(true);
	});

	it('stays quiet after "keep", until the device is in another zone', () => {
		const kept = zoneNotice('Europe/London', 'America/New_York', 'Europe/London', winter);
		expect(kept).toEqual({ show: false, kept: 'Europe/London' });
		expect(zoneNotice('Asia/Tokyo', 'America/New_York', 'Europe/London', winter)).toEqual({
			show: true,
			kept: null
		});
		expect(zoneNotice('America/New_York', 'America/New_York', 'Europe/London', winter).kept).toBe(
			null
		);
	});

	it('says nothing when the device gives no usable zone', () => {
		expect(zoneNotice('+05:00', 'UTC', null, winter).show).toBe(false);
	});

	it('names a zone by its city', () => {
		expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
		expect(zoneCity('UTC')).toBe('UTC');
	});
});

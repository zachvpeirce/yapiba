import { describe, expect, it } from 'vitest';
import { madeUpWebm } from './voice.standin.ts';
import { oggOpusSeconds, voiceSeconds, waveform, webmToOgg } from './voice.ts';

/** Walks the pages of an Ogg file, checking each one's checksum as a player would. */
function pages(ogg: Uint8Array) {
	const found: { type: number; granule: number; packets: Uint8Array[]; sound: boolean }[] = [];
	let at = 0;
	while (at < ogg.length) {
		const count = ogg[at + 26];
		const lacing = [...ogg.subarray(at + 27, at + 27 + count)];
		let body = at + 27 + count;
		const packets: Uint8Array[] = [];
		let size = 0;
		for (const piece of lacing) {
			size += piece;
			if (piece < 255) {
				packets.push(ogg.slice(body, body + size));
				body += size;
				size = 0;
			}
		}
		const page = ogg.slice(at, body);
		const view = new DataView(page.buffer);
		const said = view.getUint32(22, true);
		view.setUint32(22, 0, true);
		let crc = 0;
		for (const byte of page) {
			crc ^= byte << 24;
			for (let i = 0; i < 8; i++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
		}
		found.push({
			type: page[5],
			granule: Number(view.getBigUint64(6, true)),
			packets,
			sound: crc >>> 0 === said
		});
		at = body;
	}
	return found;
}

describe('webmToOgg', () => {
	it('keeps every packet, in order, in pages with good checksums', () => {
		const { webm, packets } = madeUpWebm(130);
		const made = pages(webmToOgg(webm));

		expect(made.every((p) => p.sound)).toBe(true);
		expect(new TextDecoder().decode(made[0].packets[0].subarray(0, 8))).toBe('OpusHead');
		expect(new TextDecoder().decode(made[1].packets[0].subarray(0, 8))).toBe('OpusTags');
		expect(made.slice(2).flatMap((p) => p.packets)).toEqual(packets);
		expect(made.map((p) => p.type)).toEqual([2, 0, 0, 0, 4]);
		// 20 ms a packet, counted at 48 kHz.
		expect(made.slice(2).map((p) => p.granule)).toEqual([48_000, 96_000, 124_800]);
	});

	it('ends a packet of exactly 255 bytes with an empty piece', () => {
		const { webm, packets } = madeUpWebm(3, 255);
		expect(
			pages(webmToOgg(webm))
				.slice(2)
				.flatMap((p) => p.packets)
		).toEqual(packets);
	});

	it('keeps what is whole of a recording cut off part way', () => {
		const { webm } = madeUpWebm(10);
		const made = pages(webmToOgg(webm.slice(0, -5)));
		expect(made.slice(2).flatMap((p) => p.packets)).toHaveLength(9);
	});

	it('refuses what is not a WebM Opus recording', () => {
		expect(() => webmToOgg(new TextEncoder().encode('not audio at all'))).toThrow();
		expect(() => webmToOgg(new Uint8Array())).toThrow();
	});
});

describe('oggOpusSeconds', () => {
	it('reads the length, less what a player skips', () => {
		// 130 packets of 20 ms, with 312 samples of lead-in.
		expect(oggOpusSeconds(webmToOgg(madeUpWebm(130).webm))).toBeCloseTo(2.6 - 312 / 48_000, 5);
	});

	it('knows nothing else', () => {
		const ogg = webmToOgg(madeUpWebm(10).webm);
		expect(oggOpusSeconds(madeUpWebm(10).webm)).toBeUndefined();
		expect(oggOpusSeconds(ogg.slice(0, -1))).toBeUndefined();
		expect(oggOpusSeconds(new Uint8Array())).toBeUndefined();
	});
});

describe('waveform', () => {
	it('scales the loudest slice to full height', () => {
		const samples = new Float32Array([0, 0.25, -0.5, 0.1, 0, 0, 0.125, 0]);
		expect(waveform(samples, 4)).toEqual([512, 1024, 0, 256]);
	});

	it('is flat for silence', () => {
		expect(waveform(new Float32Array(100), 3)).toEqual([0, 0, 0]);
	});
});

it('reads what a chat says about voice messages', () => {
	// WhatsApp takes Ogg only when the codec is named.
	expect(voiceSeconds({ 'audio/ogg': 0, 'audio/ogg; codecs=opus': 2 })).toBe(300);
	expect(voiceSeconds({ 'audio/ogg': 1 }, 60)).toBe(60);
	expect(voiceSeconds({ '*/*': 2 }, 3600)).toBe(300);
	expect(voiceSeconds({ 'audio/ogg; codecs=opus': -2, '*/*': 2 })).toBeUndefined();
	expect(voiceSeconds({ 'audio/mp4': 2 })).toBeUndefined();
	expect(voiceSeconds(undefined)).toBeUndefined();
});

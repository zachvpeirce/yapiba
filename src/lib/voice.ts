/**
 * Voice messages, for the browser that records one and the server that checks it. Networks expect
 * Opus in Ogg; most browsers record Opus in WebM. The audio is the same, so it is only repacked,
 * never encoded again.
 */

export type VoiceDetails = {
	seconds: number;
	/** Loudness over time, 0 to 1024, for drawing. */
	waveform: number[];
};

/** A recording waiting to be sent: an ordinary file that says it is a voice message. */
export type VoiceFile = File & { voice?: VoiceDetails };

export const VOICE_TYPE = 'audio/ogg';
/** What a source is told it is: some networks take Ogg only when the codec is named. */
export const VOICE_SEND_TYPE = 'audio/ogg; codecs=opus';
export const VOICE_NAME = 'voice-message.ogg';
export const MAX_VOICE_SECONDS = 5 * 60;
export const WAVE_POINTS = 64;
export const WAVE_PEAK = 1024;

/**
 * How many seconds of voice message a chat takes, from what its source says it accepts: each
 * file type and how well (above 0 means it goes), and the longest. Undefined when it takes none,
 * or says nothing.
 */
export function voiceSeconds(
	types: Record<string, number> | undefined,
	longest?: number
): number | undefined {
	const levels = new Map(
		Object.entries(types ?? {}).map(([type, level]) => [
			type.toLowerCase().replace(/\s/g, ''),
			level
		])
	);
	// The closest name the source gives decides, as the bridges themselves match them.
	const level = [VOICE_SEND_TYPE.replace(' ', ''), VOICE_TYPE, 'audio/*', '*/*']
		.map((type) => levels.get(type))
		.find((found) => found !== undefined);
	if (!level || level < 0) return undefined;
	return Math.min(Math.floor(longest || MAX_VOICE_SECONDS), MAX_VOICE_SECONDS);
}

/** What to ask the recorder for, best first. A browser with neither cannot record one. */
export const RECORDING_TYPES = ['audio/ogg;codecs=opus', 'audio/webm;codecs=opus'];

/** Opus always counts in 48 kHz samples. */
const RATE = 48_000;

/** How many samples one Opus packet holds, read from its first byte or two (RFC 6716, 3.1). */
function samplesIn(packet: Uint8Array) {
	const config = packet[0] >> 3;
	const ms =
		config < 12
			? [10, 20, 40, 60][config % 4]
			: config < 16
				? [10, 20][config % 2]
				: [2.5, 5, 10, 20][config % 4];
	const code = packet[0] & 3;
	const frames = code === 0 ? 1 : code === 3 ? packet[1] & 0x3f : 2;
	return (ms * frames * RATE) / 1000;
}

const bad = () => new Error('That recording could not be read.');

// WebM is EBML: an id, a size, then that many bytes. These are the ids looked at.
const INSIDE = new Set([
	0x18538067, // Segment
	0x1654ae6b, // Tracks
	0xae, // TrackEntry
	0x1f43b675, // Cluster
	0xa0 // BlockGroup
]);
const CODEC_PRIVATE = 0x63a2;
const SIMPLE_BLOCK = 0xa3;
const BLOCK = 0xa1;

/** A variable-length number. `keepMarker` for ids. Undefined size means "until the next one". */
function vint(data: Uint8Array, at: number, keepMarker: boolean) {
	const first = data[at];
	if (!first) throw bad();
	const length = Math.clz32(first) - 23;
	let value = keepMarker ? first : first & (0xff >> length);
	let unknown = !keepMarker && value === 0xff >> length;
	for (let i = 1; i < length; i++) {
		value = value * 256 + data[at + i];
		unknown &&= data[at + i] === 0xff;
	}
	return { value: unknown ? undefined : value, length };
}

/** The Opus header and packets of a one-track WebM recording. */
function fromWebm(data: Uint8Array) {
	let head: Uint8Array | undefined;
	const packets: Uint8Array[] = [];
	let at = 0;
	while (at < data.length) {
		const id = vint(data, at, true);
		const size = vint(data, at + id.length, false);
		const start = at + id.length + size.length;
		if (INSIDE.has(id.value!)) {
			at = start;
			continue;
		}
		if (size.value === undefined) throw bad();
		const end = start + size.value;
		// A recording cut off part way keeps what is whole.
		if (end > data.length) break;
		if (id.value === CODEC_PRIVATE) head = data.subarray(start, end);
		if (id.value === SIMPLE_BLOCK || id.value === BLOCK) {
			const track = vint(data, start, false);
			const flags = data[start + track.length + 2];
			// Several frames in one block ("lacing") is not something a recorder does.
			if (flags & 0x06) throw bad();
			const packet = data.subarray(start + track.length + 3, end);
			if (packet.length) packets.push(packet);
		}
		at = end;
	}
	if (!head || !isText(head, 0, 'OpusHead') || !packets.length) throw bad();
	return { head, packets };
}

const isText = (data: Uint8Array, at: number, text: string) =>
	[...text].every((char, i) => data[at + i] === char.charCodeAt(0));

const CRC = Array.from({ length: 256 }, (_, n) => {
	let c = n << 24;
	for (let i = 0; i < 8; i++) c = c & 0x80000000 ? (c << 1) ^ 0x04c11db7 : c << 1;
	return c >>> 0;
});

/** One Ogg page holding whole packets. */
function oggPage(packets: Uint8Array[], type: number, granule: number, sequence: number) {
	// A packet is cut into pieces of 255; a shorter piece, even an empty one, ends it.
	const lacing = packets.flatMap((p) => [
		...Array<number>(Math.floor(p.length / 255)).fill(255),
		p.length % 255
	]);
	const size = 27 + lacing.length + packets.reduce((sum, p) => sum + p.length, 0);
	const page = new Uint8Array(size);
	const view = new DataView(page.buffer);
	page.set([0x4f, 0x67, 0x67, 0x53, 0, type]); // "OggS", version 0
	view.setBigUint64(6, BigInt(granule), true);
	view.setUint32(14, 1, true); // the only stream
	view.setUint32(18, sequence, true);
	page[26] = lacing.length;
	page.set(lacing, 27);
	let at = 27 + lacing.length;
	for (const p of packets) {
		page.set(p, at);
		at += p.length;
	}
	let crc = 0;
	for (const byte of page) crc = ((crc << 8) ^ CRC[((crc >>> 24) ^ byte) & 0xff]) >>> 0;
	view.setUint32(22, crc, true);
	return page;
}

/** The same Opus audio, in Ogg (RFC 7845). */
export function webmToOgg(webm: Uint8Array): Uint8Array<ArrayBuffer> {
	const { head, packets } = fromWebm(webm);
	const vendor = new TextEncoder().encode('Yapiba');
	const tags = new Uint8Array(8 + 4 + vendor.length + 4);
	tags.set(new TextEncoder().encode('OpusTags'));
	new DataView(tags.buffer).setUint32(8, vendor.length, true);
	tags.set(vendor, 12);

	const pages = [oggPage([head], 2, 0, 0), oggPage([tags], 0, 0, 1)];
	let held: Uint8Array[] = [];
	let segments = 0;
	let samples = 0;
	let flushed = 0;
	const flush = (last: boolean) => {
		pages.push(oggPage(held, last ? 4 : 0, samples, pages.length));
		held = [];
		segments = 0;
		flushed = samples;
	};
	for (const packet of packets) {
		const needs = Math.floor(packet.length / 255) + 1;
		if (needs > 255) throw bad();
		// A page a second, and never more pieces than a page can list.
		if (held.length && (segments + needs > 255 || samples - flushed >= RATE)) flush(false);
		held.push(packet);
		segments += needs;
		samples += samplesIn(packet);
	}
	flush(true);

	const out = new Uint8Array(pages.reduce((sum, p) => sum + p.length, 0));
	let at = 0;
	for (const page of pages) {
		out.set(page, at);
		at += page.length;
	}
	return out;
}

/** How long an Ogg Opus file plays for. Undefined for anything that is not one. */
export function oggOpusSeconds(data: Uint8Array): number | undefined {
	let at = 0;
	let preSkip: number | undefined;
	let last = 0;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	while (at + 27 <= data.length && isText(data, at, 'OggS')) {
		const count = data[at + 26];
		const body = at + 27 + count;
		let size = 0;
		for (let i = 0; i < count; i++) size += data[at + 27 + i] ?? 0;
		if (body + size > data.length) return undefined;
		if (preSkip === undefined) {
			if (size < 19 || !isText(data, body, 'OpusHead')) return undefined;
			preSkip = view.getUint16(body + 10, true);
		}
		const granule = view.getBigInt64(at + 6, true);
		if (granule > 0n) last = Number(granule);
		at = body + size;
	}
	if (preSkip === undefined || at !== data.length || last <= preSkip) return undefined;
	return (last - preSkip) / RATE;
}

/** The loudest point in each of `points` slices, scaled so the loudest of all is full height. */
export function waveform(samples: Float32Array, points = WAVE_POINTS): number[] {
	const peaks = Array.from({ length: points }, (_, i) => {
		const from = Math.floor((i * samples.length) / points);
		const to = Math.floor(((i + 1) * samples.length) / points);
		let peak = 0;
		for (let at = from; at < to; at++) peak = Math.max(peak, Math.abs(samples[at]));
		return peak;
	});
	const loudest = Math.max(...peaks);
	return peaks.map((p) => (loudest ? Math.round((p / loudest) * WAVE_PEAK) : 0));
}

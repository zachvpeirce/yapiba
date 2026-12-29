/** A made-up recording for tests: WebM as a browser's recorder writes it, holding no real sound. */

const element = (id: number[], body: number[]) => [
	...id,
	// An eight-byte size, which any reader must take.
	0x01,
	0,
	0,
	0,
	0,
	(body.length >> 16) & 0xff,
	(body.length >> 8) & 0xff,
	body.length & 0xff,
	...body
];

/** A recorder does not know how long its outer parts will be, and says so. */
const open = (id: number[]) => [...id, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff];

/** `count` packets of 20 ms each. */
export function madeUpWebm(count: number, bytes = 40) {
	const head = [
		...new TextEncoder().encode('OpusHead'),
		1, // version
		1, // one channel
		312 & 0xff,
		312 >> 8, // samples to skip
		0x80,
		0xbb,
		0,
		0, // 48000
		0,
		0,
		0
	];
	const packets = Array.from({ length: count }, (_, n) =>
		// 0x78: hybrid, 20 ms, one frame.
		Uint8Array.from({ length: bytes }, (_, i) => (i ? (n + i) % 256 : 0x78))
	);
	const webm = Uint8Array.from([
		...element([0x1a, 0x45, 0xdf, 0xa3], [0]),
		...open([0x18, 0x53, 0x80, 0x67]),
		...element([0x16, 0x54, 0xae, 0x6b], element([0xae], element([0x63, 0xa2], head))),
		...open([0x1f, 0x43, 0xb6, 0x75]),
		...packets.flatMap((p, n) =>
			element([0xa3], [0x81, ((n * 20) >> 8) & 0xff, (n * 20) & 0xff, 0x80, ...p])
		)
	]);
	return { webm, packets };
}

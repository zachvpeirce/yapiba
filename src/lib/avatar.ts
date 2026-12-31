/**
 * The picture that stands for a name: a small face drawn from the name alone, so one name always
 * looks the same. Nothing is stored or fetched.
 *
 * The face's layout is adapted from the "beam" style of boring-avatars (MIT, 2021 boringdesigners),
 * https://github.com/boringdesigners/boring-avatars. Its licence is in THIRD_PARTY_NOTICES.md. The
 * colours are our own.
 */

/** The width and height of the drawing, in its own units. */
export const AVATAR_SIZE = 36;

/** How light and how strong the face and the square behind it are, in OKLCH. */
const TONES = [
	{ face: [0.82, 0.14], back: [0.45, 0.15] },
	{ face: [0.69, 0.18], back: [0.34, 0.11] },
	{ face: [0.5, 0.19], back: [0.83, 0.11] }
];
const HUES = 24;
/** How far round the colour wheel the square sits from the face. */
const APART = [60, 150, 210, 300];

export function initials(name: string): string {
	return (
		name
			.split(' ')
			.filter(Boolean)
			.map((part) => [...part][0])
			.slice(0, 2)
			.join('')
			.toUpperCase() || '?'
	);
}

/** FNV-1a, so that names which differ by a letter or its order come out far apart. */
function hash(text: string): number {
	let value = 2166136261;
	for (let i = 0; i < text.length; i++) value = Math.imul(value ^ text.charCodeAt(i), 16777619);
	return value >>> 0;
}

/** OKLCH to linear sRGB, which may fall outside what a screen can show. */
function linear(light: number, chroma: number, hue: number): number[] {
	const a = chroma * Math.cos((hue * Math.PI) / 180);
	const b = chroma * Math.sin((hue * Math.PI) / 180);
	const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s
	];
}

/** A colour and the ink (black or white) that reads best on it. */
function colour([light, chroma]: number[], hue: number) {
	let rgb = linear(light, chroma, hue);
	// Some hues cannot be that strong on a screen, so ease off until they can.
	for (let c = chroma; rgb.some((v) => v < 0 || v > 1) && c > 0; c -= 0.005) {
		rgb = linear(light, c, hue);
	}
	const shown = rgb.map((v) => Math.min(1, Math.max(0, v)));
	const hex = shown
		.map((v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))
		.map((v) =>
			Math.round(v * 255)
				.toString(16)
				.padStart(2, '0')
		)
		.join('');
	const luminance = 0.2126 * shown[0] + 0.7152 * shown[1] + 0.0722 * shown[2];
	// Black on it has more contrast than white from this brightness up.
	return { fill: `#${hex}`, ink: luminance > 0.179 ? '#000000' : '#ffffff' };
}

export function avatarFace(name: string) {
	const pick = hash(`colour:${name}`);
	const hue = (pick % HUES) * (360 / HUES) + 10;
	const tone = TONES[(pick >>> 8) % TONES.length];
	const face = colour(tone.face, hue);
	const back = colour(tone.back, hue + APART[(pick >>> 16) % APART.length]);

	const n = hash(name) >>> 1;
	const digit = (at: number) => Math.floor(n / 10 ** at) % 10;
	/** A number below `range`, negative when the digit at `at` is even. */
	const unit = (range: number, at?: number) =>
		at && digit(at) % 2 === 0 ? -(n % range) : n % range;
	const nudge = (value: number) => (value < 5 ? value + AVATAR_SIZE / 9 : value);
	const x = nudge(unit(10, 1));
	const y = nudge(unit(10, 2));
	const middle = AVATAR_SIZE / 2;

	return {
		color: face.fill,
		ink: face.ink,
		background: back.fill,
		round: digit(1) % 2 === 0,
		openMouth: digit(2) % 2 === 0,
		eyes: unit(5),
		mouth: unit(3),
		head: `translate(${x} ${y}) rotate(${unit(360)} ${middle} ${middle}) scale(${1 + unit(3) / 10})`,
		features: `translate(${x > 6 ? x / 2 : unit(8, 1)} ${y > 6 ? y / 2 : unit(7, 2)}) rotate(${unit(10, 3)} ${middle} ${middle})`
	};
}

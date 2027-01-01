import { describe, expect, it } from 'vitest';
import { avatarFace, initials } from './avatar.ts';

const names = Array.from({ length: 2000 }, (_, i) => `Person ${i}`);

function contrast(a: string, b: string) {
	const luminance = (hex: string) => {
		const [r, g, b] = [1, 3, 5]
			.map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
			.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
	return (high + 0.05) / (low + 0.05);
}

describe('avatarFace', () => {
	it('draws the same name the same way', () => {
		expect(avatarFace('Alex Rivera')).toEqual(avatarFace('Alex Rivera'));
	});

	it('offers many colours', () => {
		const faces = names.map(avatarFace);
		expect(new Set(faces.map((f) => f.color)).size).toBeGreaterThanOrEqual(60);
		expect(new Set(faces.map((f) => f.color + f.background)).size).toBeGreaterThanOrEqual(200);
	});

	it('keeps the face and the initials readable on every colour', () => {
		for (const face of names.map(avatarFace)) {
			expect(face.color).toMatch(/^#[0-9a-f]{6}$/);
			expect(contrast(face.ink, face.color)).toBeGreaterThanOrEqual(4.5);
		}
	});
});

describe('initials', () => {
	it('takes the first letter of two words', () => {
		expect(initials('alex de rivera')).toBe('AD');
		expect(initials('  ')).toBe('?');
		expect(initials('🌵 Garden')).toBe('🌵G');
	});
});

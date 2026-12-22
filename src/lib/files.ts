/** What the screens and the server both need to know about attached files. */
import type { Attachment } from './types.ts';

/** Bigger ones are left to your usual app. The server's body limit is a little above this. */
export const MAX_FILE = 25 * 1024 * 1024;

export function sizeText(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** How a file is shown. Anything unsure is just a file. */
export function kindOf({ type, mimeType = '' }: Pick<Attachment, 'type' | 'mimeType'>) {
	// SVG can carry scripts, so it is never treated as a picture.
	if (mimeType.includes('svg')) return 'file';
	if (type === 'img' || mimeType.startsWith('image/')) return 'image';
	if (type === 'video' || mimeType.startsWith('video/')) return 'video';
	if (type === 'audio' || mimeType.startsWith('audio/')) return 'audio';
	return 'file';
}

/** The line a message list shows for a message that is only a file. */
export function attachmentLine(files: (Attachment & { voice?: boolean })[]) {
	const [first] = files;
	if (!first) return '';
	if (first.sticker) return 'Sticker';
	if (first.voice) return 'Voice message';
	return { image: 'Photo', video: 'Video', audio: 'Audio', file: 'File' }[kindOf(first)];
}

/** A name with nothing in it that could mean a folder or break a header. */
export const cleanName = (name: string) =>
	// eslint-disable-next-line no-control-regex
	name
		.replace(/[\u0000-\u001f\u007f/\\]/g, '')
		.trim()
		.slice(0, 200) || 'file';

export const cleanType = (type: string) =>
	/^[\w.+-]+\/[\w.+-]+$/.test(type) ? type.toLowerCase() : 'application/octet-stream';

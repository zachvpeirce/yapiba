/**
 * Files in messages, fetched from their source when a screen shows one and never kept here. What is
 * fetched comes from the stored message, never from the request, and a received file is treated
 * as untrusted: only pictures, video and sound are ever opened in the page.
 */
import { and, eq } from 'drizzle-orm';
import { cleanName, cleanType } from '../files.ts';
import type { StoredAttachment } from '../types.ts';
import { BackendError, type MessageReader } from './backend/index.ts';
import type { Db } from './db/index.ts';
import { conversation, message } from './db/schema.ts';

export type Wanted = { chat: string; message: string; n: number; poster?: boolean };

const SHOWN =
	/^(image\/(jpeg|png|gif|webp|avif|heic|heif|bmp)|video\/(mp4|webm|ogg|quicktime|3gpp)|audio\/(mpeg|mp4|ogg|aac|wav|x-wav|webm|amr|x-m4a|opus))$/;

/** Headers for a file someone else may have made. */
export function fileHeaders(mimeType: string, name: string) {
	const type = cleanType(mimeType.split(';')[0].trim());
	const shown = SHOWN.test(type);
	return {
		'content-type': shown ? type : 'application/octet-stream',
		'content-disposition': `${shown ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(cleanName(name))}`,
		'x-content-type-options': 'nosniff',
		'content-security-policy': "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
		'cross-origin-resource-policy': 'same-origin',
		'cache-control': 'private, max-age=3600'
	};
}

const addressOf = (file: StoredAttachment, poster?: boolean) =>
	poster ? file.posterUrl : file.id?.startsWith('mxc://') ? file.id : (file.url ?? file.id);

/** One attachment, streamed through. Undefined when there is no such file. */
export async function serveAttachment(
	db: Db,
	ownerId: string,
	api: MessageReader,
	wanted: Wanted,
	range?: string
): Promise<Response | undefined> {
	const here = and(
		eq(message.ownerId, ownerId),
		eq(message.conversationId, wanted.chat),
		eq(message.id, wanted.message)
	);
	const [row] = await db.select().from(message).where(here);
	let file = row?.attachments[wanted.n];
	if (!file) return undefined;

	const ask = async (from: StoredAttachment) => {
		const address = addressOf(from, wanted.poster);
		if (!address) throw new BackendError('That file is not held any more.');
		return api.file(address, range);
	};
	let got: Response;
	try {
		got = await ask(file);
	} catch (error) {
		if (!(error instanceof BackendError) || error.fatal) throw error;
		// The source's addresses may be temporary, so ask where it is now and try once more.
		const [chat] = await db
			.select({ chatId: conversation.chatId })
			.from(conversation)
			.where(and(eq(conversation.ownerId, ownerId), eq(conversation.id, wanted.chat)));
		if (!chat) return undefined;
		const fresh = (await api.message(chat.chatId, wanted.message)).attachments;
		if (!fresh[wanted.n]) throw error;
		await db.update(message).set({ attachments: fresh }).where(here);
		file = fresh[wanted.n];
		got = await ask(file);
	}

	const headers = new Headers(
		fileHeaders(
			(!wanted.poster && file.mimeType) || got.headers.get('content-type') || '',
			file.name ?? 'file'
		)
	);
	// A length only holds if nothing was unpacked on the way.
	const keep = got.headers.get('content-encoding')
		? []
		: ['content-length', 'content-range', 'accept-ranges'];
	for (const name of keep) {
		const value = got.headers.get(name);
		if (value) headers.set(name, value);
	}
	return new Response(got.body, { status: got.status, headers });
}

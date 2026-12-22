/**
 * Making a chat, through the bridge's provisioning interface (the same as signing in,
 * `provision.ts`). Called only by the sender, so only where sending is switched on. Errors never
 * carry what the bridge answered.
 */
import { SendError, type NewChat } from '../backend/index.ts';
import type { Bridge, MatrixConfig } from './config.ts';

const network = (accountId: string) => accountId.replace(/^matrix:/, '');

export const bridgeFor = (config: MatrixConfig, accountId: string): Bridge | undefined =>
	config.secret ? config.bridges.find((b) => b.network === network(accountId)) : undefined;

export async function matrixStart(
	config: MatrixConfig,
	me: () => Promise<string>,
	{ accountId, members, group, title }: NewChat,
	patience: number
) {
	const bridge = bridgeFor(config, accountId);
	if (!bridge) throw new SendError('Set up bridge sign-in to start chats there.', true);
	const user = await me();

	/** `sure` marks a request that makes nothing, whose failure is certain to have made nothing. */
	async function call<T>(path: string, post?: object, sure = false): Promise<T> {
		const url = new URL(`${bridge!.url}/_matrix/provision/v3${path}`);
		url.searchParams.set('user_id', user);
		let response: Response;
		try {
			response = await fetch(url, {
				method: post ? 'POST' : 'GET',
				redirect: 'error',
				headers: {
					Authorization: `Bearer ${config.secret}`,
					...(post && { 'content-type': 'application/json' })
				},
				body: post && JSON.stringify(post),
				signal: AbortSignal.timeout(patience)
			});
		} catch (error) {
			const code = (error as { cause?: { code?: string } }).cause?.code;
			const absent = code === 'ECONNREFUSED' || code === 'ENOTFOUND';
			throw new SendError('The bridge did not answer.', sure || absent);
		}
		const body = response.ok ? await response.json().catch(() => undefined) : undefined;
		if (!body) {
			await response.body?.cancel().catch(() => {});
			const refused = response.status >= 400 && response.status < 500;
			throw new SendError(`The bridge answered ${response.status}.`, sure || refused);
		}
		return body as T;
	}

	const identifier = (who: NewChat['members'][number]) =>
		encodeURIComponent(who.phone ?? who.username!);

	let roomId: string | undefined;
	if (group) {
		const participants: string[] = [];
		for (const who of members) {
			const found = await call<{ id?: string }>(
				`/resolve_identifier/${identifier(who)}`,
				undefined,
				true
			).catch(() => undefined);
			if (!found?.id) throw new SendError(`The bridge did not find ${who.name} there.`, true);
			participants.push(found.id);
		}
		const made = await call<{ mxid?: string }>('/create_group/group', {
			participants,
			...(title && { name: { name: title } })
		});
		roomId = made.mxid;
	} else {
		const made = await call<{ dm_room_mxid?: string }>(`/create_dm/${identifier(members[0])}`, {});
		roomId = made.dm_room_mxid;
	}
	if (!roomId) throw new SendError('The bridge did not say what it did with it.', false);
	return { chatId: roomId };
}

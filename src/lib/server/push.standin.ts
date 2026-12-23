import { createECDH, randomBytes } from 'node:crypto';
// @ts-expect-error No types; it comes with web-push, which encrypts with it.
import ece from 'http_ece';
import type { PushMessage } from './push.ts';

/** A pretend device: its keys, and what it can read of what was sent to it. */
export function device(name = 'one') {
	const ecdh = createECDH('prime256v1');
	ecdh.generateKeys();
	const auth = randomBytes(16);
	return {
		endpoint: `https://push.example.com/send/${name}`,
		keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') },
		read: (body: Uint8Array): PushMessage =>
			JSON.parse(
				ece
					.decrypt(Buffer.from(body), {
						version: 'aes128gcm',
						privateKey: ecdh,
						authSecret: auth.toString('base64url')
					})
					.toString('utf8')
			)
	};
}

/** Matrix, with mautrix bridges, as a message backend. See `docs/MATRIX.md`. */
import type { MessageBackend } from '../backend/index.ts';
import { matrixConnected, matrixConnection } from './connection.ts';
import { matrixReader } from './reader.ts';
import { matrixSender } from './send.ts';

export const matrix: MessageBackend = {
	id: 'matrix',
	owns: (accountId) => accountId.startsWith('matrix:'),
	connected: (db, ownerId) => matrixConnected(db, ownerId),
	async reader(db, ownerId) {
		const found = await matrixConnection(db, ownerId);
		return found && matrixReader(found.config);
	},
	async sender(db, ownerId) {
		const found = await matrixConnection(db, ownerId);
		return found?.sendOn ? matrixSender(found.config) : undefined;
	}
};

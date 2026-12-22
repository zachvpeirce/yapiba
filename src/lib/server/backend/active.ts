/**
 * Which backend an install uses. One at a time: the one chosen in Settings. Until one is chosen,
 * Matrix, when it is connected, goes ahead of Beeper.
 */
import type { Db } from '../db/index.ts';
import { matrix } from '../matrix/index.ts';
import { beeper } from './beeper.ts';
import { chosenSource } from './choice.ts';
import type { MessageBackend } from './index.ts';

const BACKENDS: MessageBackend[] = [matrix, beeper];

/** The chosen one, connected or not. Else the first one connected, or Beeper. */
export async function activeBackend(
	db: Db,
	ownerId: string,
	backends: MessageBackend[] = BACKENDS,
	choice = chosenSource
): Promise<MessageBackend> {
	const chosen = await choice(db, ownerId);
	const picked = chosen && backends.find((backend) => backend.id === chosen);
	if (picked) return picked;
	for (const backend of backends) if (await backend.connected(db, ownerId)) return backend;
	return backends.at(-1)!;
}

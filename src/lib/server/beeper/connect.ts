/**
 * Connecting to a Beeper that is already running, by its address and an access token made in
 * it. Trying only reads the account list; the token is stored only once that has worked.
 */
import type { Db } from '../db/index.ts';
import { parseAddress, reach, REFUSED } from './address.ts';
import { beeperApi, BeeperError, type BeeperAccount } from './api.ts';
import { summariseAccounts } from './health.ts';
import { saveBeeperAccounts, saveBeeperToken } from './token.ts';

type Env = Record<string, string | undefined>;

/** Asks the Beeper there for its accounts. Errors are safe to show. */
export async function tryAddress(typed: string, token: string, env: Env = process.env) {
	const address = parseAddress(typed);
	if (!address) {
		throw new BeeperError('Use an address like http://127.0.0.1:23373, with nothing after it.');
	}
	if ((await reach(address, env)) === 'refused') throw new BeeperError(REFUSED);
	// A header cannot hold other characters, and the failure would read as Beeper being away.
	if (!/^[\x21-\x7e]+$/.test(token)) {
		throw new BeeperError('That does not look like a token.', true, 'token');
	}
	const accounts: BeeperAccount[] = await beeperApi(token, address).accounts();
	if (!Array.isArray(accounts))
		throw new BeeperError('That address did not answer as Beeper does.');
	return { address, ...summariseAccounts(accounts) };
}

/** Stores the connection after trying it. Sending stays off until switched on. */
export async function connectAddress(
	db: Db,
	ownerId: string,
	typed: string,
	token: string,
	env: Env = process.env
) {
	const found = await tryAddress(typed, token, env);
	await saveBeeperToken(db, ownerId, token, env, found.address);
	await saveBeeperAccounts(db, ownerId, found.stored);
}

import { hasScope, type Principal, type Scope } from '../access.ts';

/** The agent's scopes do not allow this. The route turns it into a refusal and an audit row. */
export class Denied extends Error {
	constructor(readonly scope: Scope) {
		super(`This agent may not use ${scope}.`);
	}
}

export function need(who: Principal, scope: Scope) {
	if (!hasScope(who, scope)) throw new Denied(scope);
}

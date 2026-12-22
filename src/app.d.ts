// See https://svelte.dev/docs/kit/types#app.d.ts
import type { Principal, Role } from '#lib/server/access.ts';

declare global {
	namespace App {
		interface Locals {
			user: { id: string; name: string; email: string; role: Role; local: boolean } | null;
			/** Everyone who is signed in: a person, or an agent on `/mcp`. */
			principal: Principal | null;
			/** Set briefly during an unverified first-run owner callback to issue the claim cookie. */
			pendingOwnerClaimToken?: string;
		}
	}
}

export {};

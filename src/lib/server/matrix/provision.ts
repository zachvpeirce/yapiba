/**
 * Signing a bridge in to its network, through the bridge's provisioning interface. Yapiba only
 * passes each step between the screen and the bridge: what you type (a code, a password,
 * cookies) goes straight through and is never stored or logged. It asks only for sign-in and
 * sign-out, never anything that could send.
 */
import { matrixApi } from './api.ts';
import type { Bridge, MatrixConfig } from './config.ts';

/** Safe to show to the owner. Never logged. */
export class SignInError extends Error {}

export type Flow = { id: string; name: string; description: string };
export type Login = { id: string; name: string; state: string };
export type BridgeStatus = {
	network: string;
	name: string;
	/** False when the bridge did not answer. */
	reachable: boolean;
	logins: Login[];
	flows: Flow[];
};

export type Field = {
	id: string;
	type: string;
	name: string;
	description?: string;
	options?: string[];
};

export type Step = {
	process: string;
	step: string;
	txn: string;
	instructions: string;
} & (
	| { type: 'display_and_wait'; show: 'qr' | 'code' | 'emoji' | 'nothing'; data: string }
	| { type: 'user_input'; fields: Field[] }
	/** `url` is the site to sign in to; `fields` are what to copy from it. */
	| { type: 'cookies'; url: string; fields: Field[] }
	| { type: 'complete' }
	/** A kind of step only Beeper's own apps can do. */
	| { type: 'unsupported' }
);

type Raw = {
	login_id?: string;
	type?: string;
	step_id?: string;
	txn_id?: string;
	instructions?: string;
	display_and_wait?: { type?: string; data?: string };
	user_input?: { fields?: Field[] };
	cookies?: {
		url?: string;
		fields?: { id: string; required?: boolean; sources?: { type?: string; name?: string }[] }[];
	};
};

const WAIT = 4 * 60_000;
/** Ids go into an address, so only plain ones. */
const PLAIN = /^[A-Za-z0-9._~-]{1,200}$/;
const plain = (id: string) => {
	if (!PLAIN.test(id) || id === '.' || id === '..') throw new SignInError('Start again.');
	return id;
};

function bridgeOf(config: MatrixConfig, network: string): Bridge {
	const found = config.bridges.find((b) => b.network === network);
	if (!found || !config.secret) throw new SignInError('That bridge is not set up here.');
	return found;
}

function stepOf(raw: Raw, process = raw.login_id ?? ''): Step {
	const base = {
		process,
		step: raw.step_id ?? '',
		txn: raw.txn_id ?? '',
		instructions: raw.instructions ?? ''
	};
	if (raw.type === 'display_and_wait') {
		const show = raw.display_and_wait?.type;
		return {
			...base,
			type: 'display_and_wait',
			show: show === 'qr' || show === 'code' || show === 'emoji' ? show : 'nothing',
			data: raw.display_and_wait?.data ?? ''
		};
	}
	if (raw.type === 'user_input') {
		const fields = (raw.user_input?.fields ?? []).map(
			({ id, type, name, description, options }) => ({ id, type, name, description, options })
		);
		return { ...base, type: 'user_input', fields };
	}
	if (raw.type === 'cookies') {
		const fields = (raw.cookies?.fields ?? []).map((field) => {
			const from = field.sources?.[0];
			return {
				id: field.id,
				type: 'token',
				name: from?.name || field.id,
				description: from?.type?.replaceAll('_', ' ')
			};
		});
		const url = raw.cookies?.url ?? '';
		return { ...base, type: 'cookies', url: /^https:\/\//.test(url) ? url : '', fields };
	}
	return { ...base, type: raw.type === 'complete' ? 'complete' : 'unsupported' };
}

export function signIn(config: MatrixConfig) {
	let me: Promise<string> | undefined;
	const myId = () =>
		(me ??= matrixApi(config)
			.get<{ user_id: string }>('/v3/account/whoami')
			.then((found) => found.user_id));

	async function call<T>(
		network: string,
		path: string,
		{ post, txn, signal }: { post?: object; txn?: string; signal?: AbortSignal } = {}
	): Promise<T> {
		const bridge = bridgeOf(config, network);
		const url = new URL(`${bridge.url}/_matrix/provision/v3${path}`);
		url.searchParams.set('user_id', await myId());
		if (txn) url.searchParams.set('txn_id', txn);
		const limit = AbortSignal.timeout(WAIT);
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
				signal: signal ? AbortSignal.any([signal, limit]) : limit
			});
		} catch {
			throw new SignInError('The bridge did not answer.');
		}
		const body = (await response.json().catch(() => undefined)) as
			(T & { error?: string }) | undefined;
		if (!response.ok || !body) {
			// What the bridge says about a wrong entry is written for the person signing in.
			const said = response.status < 500 && response.status !== 401 && body?.error;
			throw new SignInError(said ? said.slice(0, 300) : 'The bridge could not do that.');
		}
		return body;
	}

	return {
		async status(): Promise<BridgeStatus[]> {
			return Promise.all(
				config.bridges.map(async ({ network }) => {
					try {
						type Whoami = {
							network?: { displayname?: string };
							logins?: { id: string; name?: string; state?: { state_event?: string } }[];
						};
						const who = await call<Whoami>(network, '/whoami');
						const { flows } = await call<{ flows: Flow[] }>(network, '/login/flows');
						return {
							network,
							name: who.network?.displayname || network,
							reachable: true,
							logins: (who.logins ?? []).map((l) => ({
								id: l.id,
								name: l.name || l.id,
								state: l.state?.state_event ?? ''
							})),
							flows: flows.map(({ id, name, description }) => ({ id, name, description }))
						};
					} catch {
						return { network, name: network, reachable: false, logins: [], flows: [] };
					}
				})
			);
		},
		async start(network: string, flow: string) {
			return stepOf(await call<Raw>(network, `/login/start/${plain(flow)}`, { post: {} }));
		},
		/** For a step that shows something, this answers once you have acted on it. */
		async submit(
			network: string,
			{ process, step, type, txn }: { process: string; step: string; type: string; txn: string },
			fields: Record<string, string>,
			signal?: AbortSignal
		) {
			const path = `/login/step/${plain(process)}/${plain(step)}/${plain(type)}`;
			const raw = await call<Raw>(network, path, { post: fields, txn: txn || undefined, signal });
			return stepOf(raw, process);
		},
		async cancel(network: string, process: string) {
			await call(network, `/login/cancel/${plain(process)}`, { post: {} });
		},
		async signOut(network: string, login: string) {
			await call(network, `/logout/${encodeURIComponent(plain(login))}`, { post: {} });
		}
	};
}

/**
 * Client for headless Beeper Server's setup API at `BEEPER_URL`, or `127.0.0.1:23374` without one.
 *
 * Uses the CLI's placeholder bearer (`setup-login-public-client`) for `/v1/app/setup*`
 * endpoints. Never logs or exposes access tokens, login codes, emails, or recovery keys in
 * errors or return values meant for the browser.
 */
import { addressAt, reach, REFUSED } from './address.ts';
import { beeperAddress } from './token.ts';

/** Placeholder bearer token that Beeper CLI uses for `/v1/app/setup*` endpoints. */
export const SETUP_BEARER = 'setup-login-public-client';

export type SetupPhase = 'down' | 'needs_login' | 'awaiting_code' | 'needs_verification' | 'ready';

export type SetupErrorCode =
	| 'down'
	| 'wrong_code'
	| 'expired_code'
	| 'wrong_recovery_key'
	| 'verification_cancelled'
	| 'verification_gone'
	| 'no_token'
	| 'bad_request'
	| 'server_error';

/** Safe to show and log: never carries tokens, codes, recovery keys, or raw server bodies. */
export class SetupError extends Error {
	constructor(
		readonly code: SetupErrorCode,
		message: string
	) {
		super(message);
		this.name = 'SetupError';
	}
}

export type SasEmoji = {
	emoji: string;
	description: string;
};

const ACTIONS = ['accept', 'cancel', 'sas.start', 'sas.confirm'] as const;
export type VerificationAction = (typeof ACTIONS)[number];

export type VerificationView = {
	id: string;
	/** Whether the other device asked (`incoming`) or this one did. */
	direction?: 'incoming' | 'outgoing';
	/** What Beeper Server will take for this request now. */
	actions: VerificationAction[];
	state: 'requested' | 'ready' | 'comparing' | 'confirmed' | 'done' | 'cancelled';
	deviceName?: string;
	emojis?: SasEmoji[];
	decimals?: number[];
	cancelReason?: string;
};

export type SetupState = {
	phase: SetupPhase;
	serverState?: string;
	matrixLoggedIn: boolean;
	e2eeVerified: boolean;
	verificationRequired: boolean;
	hasRecoveryKey: boolean;
	verifications: VerificationView[];
};

type RawRecord = Record<string, unknown>;

const asRecord = (v: unknown): RawRecord | undefined =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as RawRecord) : undefined;

const asString = (v: unknown): string | undefined =>
	typeof v === 'string' && v.trim() ? v.trim() : undefined;

const asBool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

const bare = (emoji: string) => emoji.replaceAll('\uFE0F', '');

/** The 64 emojis Matrix verification draws from, with the names its specification gives them. */
const SAS_NAMES = new Map(
	`
	🐶 Dog,🐱 Cat,🦁 Lion,🐎 Horse,🦄 Unicorn,🐷 Pig,🐘 Elephant,🐰 Rabbit,🐼 Panda,🐓 Rooster,
	🐧 Penguin,🐢 Turtle,🐟 Fish,🐙 Octopus,🦋 Butterfly,🌷 Flower,🌳 Tree,🌵 Cactus,🍄 Mushroom,
	🌏 Globe,🌙 Moon,☁️ Cloud,🔥 Fire,🍌 Banana,🍎 Apple,🍓 Strawberry,🌽 Corn,🍕 Pizza,🎂 Cake,
	❤️ Heart,😀 Smiley,🤖 Robot,🎩 Hat,👓 Glasses,🔧 Spanner,🎅 Santa,👍 Thumbs up,☂️ Umbrella,
	⌛ Hourglass,⏰ Clock,🎁 Gift,💡 Light bulb,📕 Book,✏️ Pencil,📎 Paperclip,✂️ Scissors,🔒 Lock,
	🔑 Key,🔨 Hammer,☎️ Telephone,🏁 Flag,🚂 Train,🚲 Bicycle,✈️ Aeroplane,🚀 Rocket,🏆 Trophy,
	⚽ Ball,🎸 Guitar,🎺 Trumpet,🔔 Bell,⚓ Anchor,🎧 Headphones,📁 Folder,📌 Pin
`
		.split(',')
		.map((entry) => {
			const [emoji, ...name] = entry.trim().split(' ');
			return [bare(emoji), name.join(' ')];
		})
);

/** Beeper Server sends the emojis as one string. Each pictograph in it, in order. */
function splitEmojis(text: string): SasEmoji[] | undefined {
	const list = [...new Intl.Segmenter().segment(text)]
		.map((part) => part.segment)
		.filter((part) => /\p{Extended_Pictographic}/u.test(part))
		.map((emoji) => ({ emoji, description: SAS_NAMES.get(bare(emoji)) ?? '' }));
	return list.length ? list : undefined;
}

/** Parses emojis given as a string, or across object (`{ emoji, description }` / `{ symbol, name }`) or tuple shapes. */
export function parseEmojis(raw: unknown): SasEmoji[] | undefined {
	const rec = asRecord(raw);
	const text = asString(asRecord(rec?.sas)?.emojis);
	if (text) return splitEmojis(text);
	const list = Array.isArray(raw)
		? raw
		: Array.isArray(rec?.emojis)
			? rec.emojis
			: Array.isArray(rec?.emoji)
				? rec.emoji
				: Array.isArray(asRecord(rec?.sas)?.emojis)
					? (asRecord(rec?.sas)!.emojis as unknown[])
					: Array.isArray(asRecord(rec?.sas)?.emoji)
						? (asRecord(rec?.sas)!.emoji as unknown[])
						: undefined;
	if (!list || !list.length) return undefined;
	const parsed: SasEmoji[] = [];
	for (const item of list) {
		if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'string') {
			parsed.push({ emoji: item[0], description: item[1] });
			continue;
		}
		const obj = asRecord(item);
		if (!obj) continue;
		const emoji = asString(obj.emoji) ?? asString(obj.symbol);
		const description = asString(obj.description) ?? asString(obj.name) ?? asString(obj.label);
		if (emoji && description) parsed.push({ emoji, description });
	}
	return parsed.length ? parsed : undefined;
}

function parseDecimals(raw: RawRecord): number[] | undefined {
	let candidate = raw.decimals ?? asRecord(raw.sas)?.decimals;
	if (typeof candidate === 'string') candidate = (candidate.match(/\d+/g) ?? []).map(Number);
	if (!Array.isArray(candidate)) return undefined;
	const nums = candidate.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
	return nums.length ? nums : undefined;
}

function normaliseVerificationState(
	rawState: string | undefined,
	hasEmojis: boolean
): VerificationView['state'] {
	const s = (rawState ?? '').toLowerCase();
	if (s === 'done' || s === 'completed' || s === 'verified') return 'done';
	if (['cancelled', 'canceled', 'failed', 'expired', 'error'].includes(s)) return 'cancelled';
	if (s === 'confirmed' || s === 'waiting_for_other' || s === 'waiting') return 'confirmed';
	if (s === 'comparing' || s === 'sas_ready' || s === 'showing_sas' || s === 'started') {
		return hasEmojis ? 'comparing' : 'ready';
	}
	if (s === 'ready' || s === 'accepted') return hasEmojis ? 'comparing' : 'ready';
	return hasEmojis ? 'comparing' : 'requested';
}

/** What Beeper Server says it will take. A server that does not say is read from the state. */
function parseActions(
	raw: unknown,
	state: VerificationView['state'],
	direction: VerificationView['direction']
): VerificationAction[] {
	const byState: Record<VerificationView['state'], VerificationAction[]> = {
		requested: ['accept', 'cancel'],
		ready: ['sas.start', 'cancel'],
		comparing: ['sas.confirm', 'cancel'],
		confirmed: ['cancel'],
		done: [],
		cancelled: []
	};
	const said = Array.isArray(raw) ? ACTIONS.filter((a) => raw.includes(a)) : byState[state];
	// Only the other side can accept a request made here.
	return direction === 'outgoing' ? said.filter((a) => a !== 'accept') : said;
}

export function parseVerification(raw: unknown): VerificationView | undefined {
	// Starting and answering a verification reply with `{ session, verification }`.
	const outer = asRecord(raw);
	const rec = asRecord(outer?.verification) ?? outer;
	if (!rec) return undefined;
	const id = asString(rec.id) ?? asString(rec.transactionID) ?? asString(rec.requestId);
	if (!id) return undefined;
	const emojis = parseEmojis(rec);
	const decimals = parseDecimals(rec);
	const state = normaliseVerificationState(asString(rec.state) ?? asString(rec.status), !!emojis);
	const deviceName =
		asString(asRecord(rec.otherDevice)?.name) ??
		asString(rec.otherDeviceName) ??
		asString(rec.deviceName) ??
		asString(rec.fromDevice) ??
		asString(rec.deviceID);
	const cancelReason =
		state === 'cancelled'
			? (asString(asRecord(rec.error)?.reason) ??
				asString(rec.cancelReason) ??
				asString(rec.reason) ??
				'Verification was cancelled.')
			: undefined;
	const direction =
		rec.direction === 'incoming' || rec.direction === 'outgoing' ? rec.direction : undefined;
	return {
		id,
		state,
		...(direction && { direction }),
		actions: parseActions(rec.availableActions, state, direction),
		...(deviceName && { deviceName: deviceName.slice(0, 80) }),
		...(emojis && { emojis }),
		...(decimals && { decimals }),
		...(cancelReason && { cancelReason: cancelReason.slice(0, 120) })
	};
}

export function parseVerifications(raw: unknown): VerificationView[] {
	const rec = asRecord(raw);
	const list = Array.isArray(raw)
		? raw
		: Array.isArray(rec?.verifications)
			? rec.verifications
			: Array.isArray(rec?.items)
				? rec.items
				: [];
	return list.map(parseVerification).filter((v): v is VerificationView => !!v);
}

/**
 * Normalises `GET /v1/app/setup` (fields `e2ee`, `matrix`, `state`, `verification`) into
 * Yapiba's setup phase without ever copying `matrix.accessToken` or other secrets.
 */
export function interpretSetupState(
	raw: unknown,
	verifications: VerificationView[] = [],
	hasPendingEmail = false
): SetupState {
	const rec = asRecord(raw) ?? {};
	const serverState = asString(rec.state);
	// Beeper Server writes `needs-verification`.
	const stateWord = (serverState ?? '').toLowerCase().replaceAll('-', '_');
	const matrix = asRecord(rec.matrix) ?? {};
	const e2ee = asRecord(rec.e2ee) ?? {};
	const verification = asRecord(rec.verification) ?? {};

	const matrixLoggedIn =
		asBool(matrix.loggedIn) ??
		asBool(matrix.authenticated) ??
		(!!asString(matrix.userID) ||
			!!asString(matrix.userId) ||
			[
				'ready',
				'complete',
				'completed',
				'connected',
				'logged_in',
				'needs_verification',
				'verification',
				'verifying',
				'unverified'
			].includes(stateWord));

	const e2eeVerified =
		asBool(e2ee.verified) ??
		asBool(e2ee.isVerified) ??
		asBool(verification.verified) ??
		['ready', 'complete', 'completed', 'connected'].includes(stateWord);

	const verificationRequired =
		asBool(verification.required) ??
		asBool(e2ee.needsVerification) ??
		(matrixLoggedIn && !e2eeVerified);

	const hasRecoveryKey =
		asBool(e2ee.hasRecoveryKey) ??
		asBool(verification.hasRecoveryKey) ??
		asBool(e2ee.recoveryKeyAvailable) ??
		true;

	let phase: SetupPhase;
	if (
		['ready', 'complete', 'completed', 'connected'].includes(stateWord) &&
		!verificationRequired
	) {
		phase = 'ready';
	} else if (
		[
			'needs_verification',
			'verification',
			'verifying',
			'unverified',
			'awaiting_verification'
		].includes(stateWord) ||
		(matrixLoggedIn && verificationRequired)
	) {
		phase = 'needs_verification';
	} else if (
		['awaiting_code', 'code_sent', 'email_sent', 'pending_code'].includes(stateWord) ||
		(!matrixLoggedIn && hasPendingEmail)
	) {
		phase = 'awaiting_code';
	} else if (matrixLoggedIn && e2eeVerified) {
		phase = 'ready';
	} else {
		phase = 'needs_login';
	}

	return {
		phase,
		...(serverState && { serverState }),
		matrixLoggedIn,
		e2eeVerified,
		verificationRequired,
		hasRecoveryKey,
		verifications
	};
}

/** Pulls a short error hint from an error JSON body without ever exposing it to callers. */
function errorHint(body: unknown): string {
	const rec = asRecord(body);
	if (!rec) return '';
	const nested = asRecord(rec.error);
	return [rec.code, rec.errcode, rec.error, rec.message, nested?.code, nested?.message]
		.filter((v): v is string => typeof v === 'string')
		.join(' ')
		.toLowerCase();
}

function classifyFailure(
	status: number,
	body: unknown,
	context: 'response' | 'recovery' | 'verification' | 'generic'
): SetupError {
	const hint = errorHint(body);
	if (context === 'response') {
		if (status === 410 || hint.includes('expir')) {
			return new SetupError(
				'expired_code',
				'That code has expired. Request a new code and try again.'
			);
		}
		if (
			status === 400 ||
			status === 401 ||
			status === 403 ||
			hint.includes('invalid') ||
			hint.includes('wrong') ||
			hint.includes('mismatch') ||
			hint.includes('incorrect')
		) {
			return new SetupError(
				'wrong_code',
				'That code did not match. Check your email and try again.'
			);
		}
	}
	if (context === 'recovery') {
		if (
			status === 400 ||
			status === 401 ||
			status === 403 ||
			hint.includes('invalid') ||
			hint.includes('wrong')
		) {
			return new SetupError(
				'wrong_recovery_key',
				'That recovery code was not accepted. Check it and try again.'
			);
		}
	}
	if (context === 'verification') {
		if (hint.includes('unknown transaction')) {
			return new SetupError(
				'verification_gone',
				'That verification request is no longer open. Start a new one.'
			);
		}
		if (status === 409 || status === 410 || hint.includes('cancel')) {
			return new SetupError(
				'verification_cancelled',
				'Verification was cancelled. Start a new verification or use your recovery code.'
			);
		}
	}
	if (status >= 400 && status < 500) {
		return new SetupError('bad_request', `Beeper Server did not accept that request (${status}).`);
	}
	return new SetupError('server_error', `Beeper Server answered ${status}.`);
}

export type BeeperSetupClient = {
	/** `GET /v1/app/setup` plus active verifications when relevant. */
	status(hasPendingEmail?: boolean): Promise<SetupState>;
	/** `POST /v1/app/setup/start` followed by `POST /v1/app/setup/email`. */
	sendEmailCode(email: string): Promise<{ request?: string }>;
	/** `POST /v1/app/setup/response`. Returns the access token to be encrypted and stored immediately. */
	submitCode(code: string, request?: string): Promise<{ accessToken: string }>;
	/** `GET /v1/app/setup/verifications` */
	listVerifications(): Promise<VerificationView[]>;
	/** `POST /v1/app/setup/verifications` */
	startVerification(): Promise<VerificationView | undefined>;
	/** `POST /v1/app/setup/verifications/{id}/accept` */
	acceptVerification(id: string): Promise<VerificationView | undefined>;
	/** `POST /v1/app/setup/verifications/{id}/cancel` */
	cancelVerification(id: string): Promise<void>;
	/** `POST /v1/app/setup/verifications/{id}/sas/start` */
	startSas(id: string): Promise<VerificationView | undefined>;
	/** `POST /v1/app/setup/verifications/{id}/sas/confirm` */
	confirmSas(id: string): Promise<VerificationView | undefined>;
	/** `POST /v1/app/setup/verification/recovery-key` */
	submitRecoveryKey(recoveryKey: string): Promise<void>;
};

export function beeperSetupClient(
	at: number | string = beeperAddress('setup'),
	token?: string,
	timeoutMs = 15_000,
	/** Requests that are over. Beeper Server can go on listing one, so keep this between calls. */
	dropped = new Set<string>()
): BeeperSetupClient {
	const base = addressAt(at);

	/** Signing in takes the placeholder; everything after it takes the token, once there is one. */
	const firstBearer = (path: string) =>
		!token || /\/setup\/(start|email|response)$/.test(path) ? SETUP_BEARER : token;

	async function call<T = unknown>(
		method: 'GET' | 'POST',
		path: string,
		body?: Record<string, unknown>,
		context: 'response' | 'recovery' | 'verification' | 'generic' = 'generic',
		bearer: string = firstBearer(path),
		retried = false
	): Promise<T> {
		const url = new URL(path, base);
		if (url.origin !== base) {
			throw new SetupError('bad_request', 'Refused an unexpected Beeper Server address.');
		}
		const allowed = await reach(base);
		if (allowed === 'refused') throw new SetupError('bad_request', REFUSED);
		let response: Response;
		try {
			response = await fetch(url, {
				method,
				redirect: 'error',
				headers: {
					Authorization: `Bearer ${bearer}`,
					...(body !== undefined && { 'content-type': 'application/json' })
				},
				body: body !== undefined ? JSON.stringify(body) : undefined,
				signal: AbortSignal.timeout(timeoutMs)
			});
		} catch {
			if (method === 'POST') console.error('Beeper setup:', method, url.pathname, 'no answer');
			throw new SetupError('down', 'Beeper Server did not answer. Check that it is running.');
		}

		// The other bearer, once: a stored token can be out of date, and a signed-in server
		// refuses the placeholder.
		if (response.status === 401 && token && !retried) {
			const other = bearer === token ? SETUP_BEARER : token;
			return call<T>(method, path, body, context, other, true);
		}

		const text = await response.text().catch(() => '');
		let parsed: unknown = undefined;
		if (text) {
			try {
				parsed = JSON.parse(text);
			} catch {
				// Non-JSON error body; keep undefined so raw text is never exposed.
			}
		}
		if (!response.ok) {
			// The status and path only: never a token, a code or what was answered.
			if (method === 'POST') {
				console.error('Beeper setup:', method, url.pathname, response.status);
			}
			throw classifyFailure(response.status, parsed, context);
		}
		return parsed as T;
	}

	const verPath = (id: string, suffix = '') =>
		`/v1/app/setup/verifications/${encodeURIComponent(id)}${suffix}`;

	const open = (list: VerificationView[]) => list.filter((v) => !dropped.has(v.id));

	/** An action on one request. One Beeper Server no longer knows is dropped. */
	async function act(id: string, suffix: string) {
		try {
			return await call('POST', verPath(id, suffix), {}, 'verification');
		} catch (caught) {
			if (caught instanceof SetupError && caught.code === 'verification_gone') dropped.add(id);
			throw caught;
		}
	}

	return {
		async status(hasPendingEmail = false) {
			const raw = await call('GET', '/v1/app/setup');
			const initial = interpretSetupState(raw, [], hasPendingEmail);
			if (initial.phase === 'needs_verification') {
				const verifications = await call('GET', '/v1/app/setup/verifications')
					.then(parseVerifications)
					.then(open)
					.catch(() => []);
				return { ...initial, verifications };
			}
			return initial;
		},

		async sendEmailCode(email) {
			const started = asRecord(await call('POST', '/v1/app/setup/start', {}));
			const request = asString(started?.setupRequestID);
			if (!request) {
				throw new SetupError('server_error', 'Beeper Server did not start a sign-in.');
			}
			await call('POST', '/v1/app/setup/email', { email, setupRequestID: request });
			return { request };
		},

		async submitCode(code, request) {
			const reply = asRecord(
				await call(
					'POST',
					'/v1/app/setup/response',
					{
						response: code,
						...(request && { setupRequestID: request })
					},
					'response'
				)
			);
			const matrix = asRecord(reply?.matrix);
			const accessToken =
				asString(matrix?.accessToken) ??
				asString(matrix?.access_token) ??
				asString(reply?.accessToken) ??
				asString(reply?.access_token);
			if (!accessToken) {
				throw new SetupError(
					'no_token',
					'Sign-in finished, but Beeper Server did not return an access token.'
				);
			}
			return { accessToken };
		},

		async listVerifications() {
			const raw = await call('GET', '/v1/app/setup/verifications', undefined, 'verification');
			return open(parseVerifications(raw));
		},

		async startVerification() {
			const raw = await call('POST', '/v1/app/setup/verifications', {}, 'verification');
			return parseVerification(raw);
		},

		async acceptVerification(id) {
			return parseVerification(await act(id, '/accept'));
		},

		async cancelVerification(id) {
			try {
				await act(id, '/cancel');
			} catch (caught) {
				// Already gone is as good as cancelled.
				if (!(caught instanceof SetupError && caught.code === 'verification_gone')) throw caught;
			}
			dropped.add(id);
		},

		async startSas(id) {
			return parseVerification(await act(id, '/sas/start'));
		},

		async confirmSas(id) {
			return parseVerification(await act(id, '/sas/confirm'));
		},

		async submitRecoveryKey(recoveryKey) {
			await call('POST', '/v1/app/setup/verification/recovery-key', { recoveryKey }, 'recovery');
		}
	};
}

/**
 * Reusable model endpoints (OpenAI-compatible chat servers and /v1/systemone decision servers).
 * API keys are encrypted at rest via `keys.ts` (`purpose: 'agent-provider-key'`) and never sent
 * back to browsers.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { and, asc, eq } from 'drizzle-orm';
import { isHomeAddress } from '../classify/systemone.ts';
import type { Db } from '../db/index.ts';
import { modelProvider } from '../db/schema.ts';
import { open, seal } from '../keys.ts';

export type ProviderKind = 'openai-chat' | 'systemone-decision';
export type NetworkZone = 'home' | 'external';

export type ProviderView = {
	id: string;
	name: string;
	kind: ProviderKind;
	baseUrl: string;
	hasKey: boolean;
	keyHint: string | null;
	defaultModel: string;
	allowExternalPrivateData: boolean;
	enabled: boolean;
	network: NetworkZone;
	createdAt: Date;
	updatedAt: Date;
};

export class ProviderError extends Error {}

const NAME_RE = /^[\p{L}\p{N} ._'()/-]{1,80}$/u;

export function normalizeBaseUrl(raw: string): string {
	let parsed: URL;
	try {
		parsed = new URL(raw.trim());
	} catch {
		throw new ProviderError('Enter a valid http:// or https:// endpoint URL.');
	}
	if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
		throw new ProviderError('Endpoint URL must use http:// or https://.');
	}
	return parsed.toString().replace(/\/+$/, '');
}

/** Quick synchronous check for UI display; async DNS check runs before outbound requests. */
export function quickNetworkZone(baseUrl: string): NetworkZone {
	try {
		const { hostname } = new URL(baseUrl);
		const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
		if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local'))
			return 'home';
		if (isIP(host)) return isHomeAddress(host) ? 'home' : 'external';
		return 'external';
	} catch {
		return 'external';
	}
}

/** Resolves DNS to verify whether every IP behind `baseUrl` stays on the home network. */
export async function resolveNetworkZone(baseUrl: string): Promise<NetworkZone> {
	try {
		const { hostname } = new URL(baseUrl);
		const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();
		if (host === 'localhost' || host.endsWith('.localhost')) return 'home';
		const addrs = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
		if (addrs.length && addrs.every((a) => isHomeAddress(a.address))) return 'home';
		return 'external';
	} catch {
		return quickNetworkZone(baseUrl);
	}
}

function maskHint(key: string): string {
	const trimmed = key.trim();
	if (trimmed.length <= 4) return '••••';
	return `…${trimmed.slice(-4)}`;
}

function toView(row: typeof modelProvider.$inferSelect): ProviderView {
	return {
		id: row.id,
		name: row.name,
		kind: row.kind,
		baseUrl: row.baseUrl,
		hasKey: !!row.apiKey,
		keyHint: row.keyHint,
		defaultModel: row.defaultModel,
		allowExternalPrivateData: row.allowExternalPrivateData,
		enabled: row.enabled,
		network: quickNetworkZone(row.baseUrl),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

export async function listProviders(db: Db, ownerId: string): Promise<ProviderView[]> {
	const rows = await db
		.select()
		.from(modelProvider)
		.where(eq(modelProvider.ownerId, ownerId))
		.orderBy(asc(modelProvider.createdAt), asc(modelProvider.name));
	return rows.map(toView);
}

export async function getProviderRow(db: Db, ownerId: string, id: string) {
	const [row] = await db
		.select()
		.from(modelProvider)
		.where(and(eq(modelProvider.ownerId, ownerId), eq(modelProvider.id, id)));
	return row ?? null;
}

export function decryptProviderKey(row: typeof modelProvider.$inferSelect): string | undefined {
	if (!row.apiKey) return undefined;
	return open('agent-provider-key', row.apiKey);
}

export async function createProvider(
	db: Db,
	ownerId: string,
	input: {
		name: string;
		kind: ProviderKind;
		baseUrl: string;
		apiKey?: string;
		defaultModel?: string;
		allowExternalPrivateData?: boolean;
		enabled?: boolean;
	}
): Promise<ProviderView> {
	const name = input.name.trim();
	if (!NAME_RE.test(name)) throw new ProviderError('Give the endpoint a short name.');
	const baseUrl = normalizeBaseUrl(input.baseUrl);
	const key = input.apiKey?.trim();
	const id = crypto.randomUUID();
	const [row] = await db
		.insert(modelProvider)
		.values({
			ownerId,
			id,
			name,
			kind: input.kind,
			baseUrl,
			apiKey: key ? seal('agent-provider-key', key) : null,
			keyHint: key ? maskHint(key) : null,
			defaultModel: (input.defaultModel ?? '').trim().slice(0, 160),
			allowExternalPrivateData: !!input.allowExternalPrivateData,
			enabled: input.enabled ?? true
		})
		.returning();
	return toView(row);
}

export async function updateProvider(
	db: Db,
	ownerId: string,
	id: string,
	patch: {
		name?: string;
		kind?: ProviderKind;
		baseUrl?: string;
		/** Pass empty string to clear a stored key; omit to leave unchanged. */
		apiKey?: string;
		defaultModel?: string;
		allowExternalPrivateData?: boolean;
		enabled?: boolean;
	}
): Promise<ProviderView | null> {
	const set: Partial<typeof modelProvider.$inferInsert> = { updatedAt: new Date() };
	if (patch.name !== undefined) {
		const name = patch.name.trim();
		if (!NAME_RE.test(name)) throw new ProviderError('Give the endpoint a short name.');
		set.name = name;
	}
	if (patch.kind !== undefined) set.kind = patch.kind;
	if (patch.baseUrl !== undefined) set.baseUrl = normalizeBaseUrl(patch.baseUrl);
	if (patch.apiKey !== undefined) {
		const key = patch.apiKey.trim();
		set.apiKey = key ? seal('agent-provider-key', key) : null;
		set.keyHint = key ? maskHint(key) : null;
	}
	if (patch.defaultModel !== undefined) set.defaultModel = patch.defaultModel.trim().slice(0, 160);
	if (patch.allowExternalPrivateData !== undefined) {
		set.allowExternalPrivateData = patch.allowExternalPrivateData;
	}
	if (patch.enabled !== undefined) set.enabled = patch.enabled;

	const [row] = await db
		.update(modelProvider)
		.set(set)
		.where(and(eq(modelProvider.ownerId, ownerId), eq(modelProvider.id, id)))
		.returning();
	return row ? toView(row) : null;
}

export async function removeProvider(db: Db, ownerId: string, id: string): Promise<boolean> {
	const rows = await db
		.delete(modelProvider)
		.where(and(eq(modelProvider.ownerId, ownerId), eq(modelProvider.id, id)))
		.returning({ id: modelProvider.id });
	return rows.length > 0;
}

export type ProviderTestResult = {
	ok: boolean;
	network: NetworkZone;
	latencyMs: number;
	models: string[];
	error?: string;
};

/** Probes `/v1/models` (or `/models` if baseUrl already ends with `/v1`) with strict redirect and timeout caps. */
export async function testProviderConnection(
	db: Db,
	ownerId: string,
	id: string,
	fetchImpl: typeof fetch = fetch
): Promise<ProviderTestResult> {
	const row = await getProviderRow(db, ownerId, id);
	if (!row) throw new ProviderError('Endpoint not found.');
	const network = await resolveNetworkZone(row.baseUrl);
	const key = decryptProviderKey(row);
	const base = row.baseUrl.replace(/\/+$/, '');
	const modelsUrl = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
	const started = performance.now();

	try {
		const res = await fetchImpl(modelsUrl, {
			method: 'GET',
			headers: {
				accept: 'application/json',
				...(key && { authorization: `Bearer ${key}` })
			},
			redirect: 'error',
			signal: AbortSignal.timeout(10_000)
		});
		const latencyMs = Math.round(performance.now() - started);
		if (!res.ok) {
			return {
				ok: false,
				network,
				latencyMs,
				models: [],
				error: `Endpoint answered HTTP ${res.status}.`
			};
		}
		const body = (await res.json().catch(() => null)) as { data?: { id?: unknown }[] } | null;
		const models = Array.isArray(body?.data)
			? body.data
					.map((m) => (typeof m?.id === 'string' ? m.id : ''))
					.filter(Boolean)
					.slice(0, 50)
			: [];
		return { ok: true, network, latencyMs, models };
	} catch (err) {
		const latencyMs = Math.round(performance.now() - started);
		const msg =
			err instanceof Error && err.name === 'TimeoutError'
				? 'Endpoint timed out after 10 seconds.'
				: 'Could not reach the endpoint.';
		return { ok: false, network, latencyMs, models: [], error: msg };
	}
}

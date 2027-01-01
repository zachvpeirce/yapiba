import { PGlite } from '@electric-sql/pglite';
import { fuzzystrmatch } from '@electric-sql/pglite/contrib/fuzzystrmatch';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { drizzle as pglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as postgresJs } from 'drizzle-orm/postgres-js';
import { migrate as migratePostgres } from 'drizzle-orm/postgres-js/migrator';
import { mkdirSync } from 'node:fs';
import postgres from 'postgres';
import { loadGeneral } from '../general.ts';
import { judgeWaiting, markWrittenReactions } from '../messages.ts';
import * as schema from './schema.ts';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

const migrationsFolder = 'drizzle';

/** What search is built on. A Postgres server has these already; the built-in one is handed them. */
const extensions = { fuzzystrmatch, pg_trgm, unaccent };

/**
 * `url` means a Postgres server. Without it, Postgres runs inside this process and keeps
 * its files in `dir` (in memory when there is none, for tests).
 */
export async function openDb({ url, dir }: { url?: string; dir?: string }): Promise<Db> {
	if (url) {
		const db = postgresJs(postgres(url), { schema });
		await migratePostgres(db, { migrationsFolder });
		return db;
	}
	if (dir) mkdirSync(dir, { recursive: true });
	const db = pglite(new PGlite({ dataDir: dir, extensions }), { schema });
	await migratePglite(db, { migrationsFolder });
	return db;
}

// Kept on globalThis so a dev-server reload does not open the same files twice.
const held = globalThis as { yapDb?: Promise<Db> };

export function getDb(dev: boolean): Promise<Db> {
	const url = process.env.DATABASE_URL;
	const local = process.env.YAP_SAMPLE ? '.data/sample' : '.data/db';
	const dir = process.env.YAP_DATA_DIR ?? (dev ? local : undefined);
	if (!url && !dir) throw new Error('Set DATABASE_URL (or YAP_DATA_DIR) to say where data lives.');
	const open = async () => {
		const db = await openDb({ url, dir });
		// First: what follows reckons in the owner's time zone.
		await loadGeneral(db);
		// Rows stored before the app knew these for reactions.
		await markWrittenReactions(db);
		await judgeWaiting(db);
		return db;
	};
	return (held.yapDb ??= open().catch((error) => {
		// Try again next time, instead of keeping the failure until a restart.
		held.yapDb = undefined;
		throw error;
	}));
}

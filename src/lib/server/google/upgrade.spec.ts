/** Links made before `contact_sync_link` existed must survive the move to it. */
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps the Google links an install already has', async () => {
	const files = readdirSync('drizzle')
		.filter((f) => f.endsWith('.sql'))
		.sort();
	const read = (f: string) => readFileSync(`drizzle/${f}`, 'utf8');
	// By what it does, not its number: the number changes if the migration is generated again.
	const move = files.findIndex((f) => read(f).includes('CREATE TABLE "contact_sync_link"'));
	const db = new PGlite();
	for (const f of files.slice(0, move)) await db.exec(read(f));
	await db.exec(`
		INSERT INTO "user" (id, name, email) VALUES ('o', 'O', 'o@example.com');
		INSERT INTO google_contact (owner_id, resource_name, person_id, record, base)
		VALUES ('o', 'people/c1', 'a', '{}', '{"nickname":"Tay"}'), ('o', 'people/c2', NULL, '{}', NULL);
	`);
	await db.exec(read(files[move]));
	const { rows } = await db.query(
		'SELECT provider, external_id, person_id, base FROM contact_sync_link'
	);
	expect(rows).toEqual([
		{ provider: 'google', external_id: 'people/c1', person_id: 'a', base: { nickname: 'Tay' } }
	]);
	await db.close();
}, 60_000);

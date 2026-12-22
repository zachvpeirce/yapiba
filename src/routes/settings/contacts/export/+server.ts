/** Every contact as one vCard file, or as CSV with `?format=csv`. */
import { dev } from '$app/env';
import { error } from '@sveltejs/kit';
import { can } from '#lib/server/access.ts';
import { exportCsv } from '#lib/server/csv.ts';
import { getDb } from '#lib/server/db/index.ts';
import { exportVcards } from '#lib/server/vcard.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const user = locals.user;
	if (!user || !can(user, 'people')) error(403, 'You do not have access to that.');
	const csv = url.searchParams.get('format') === 'csv';
	const db = await getDb(dev);
	const file = await (csv ? exportCsv(db, user.id) : exportVcards(db, user.id));
	return new Response(file, {
		headers: {
			'content-type': csv ? 'text/csv; charset=utf-8' : 'text/vcard; charset=utf-8',
			'content-disposition': `attachment; filename="yapiba-contacts.${csv ? 'csv' : 'vcf'}"`,
			'cache-control': 'no-store'
		}
	});
};

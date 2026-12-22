import { dev } from '$app/env';
import { requireOwner } from '#lib/server/access.ts';
import { audit } from '#lib/server/audit.ts';
import { exportBackup } from '#lib/server/backup.ts';
import { getDb } from '#lib/server/db/index.ts';
import { dayKey } from '#lib/rules.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const who = requireOwner(event);
	const db = await getDb(dev);
	const backup = await exportBackup(db, who.ownerId);
	await audit(db, { who, action: 'backup.export', result: 'ok' });
	return new Response(JSON.stringify(backup, null, '\t'), {
		headers: {
			'content-type': 'application/json',
			'content-disposition': `attachment; filename="yapiba-backup-${dayKey(new Date())}.json"`,
			'cache-control': 'no-store'
		}
	});
};

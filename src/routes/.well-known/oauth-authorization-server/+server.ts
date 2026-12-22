import { originOf, serverMetadata } from '#lib/server/oauth.ts';
import { answer, preflight } from '#lib/server/oauthHttp.ts';
import type { RequestHandler } from './$types';

/** RFC 8414. */
export const GET: RequestHandler = ({ url }) => answer(serverMetadata(originOf(url)));
export const OPTIONS: RequestHandler = () => preflight();

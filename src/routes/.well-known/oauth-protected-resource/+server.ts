import { originOf, resourceMetadata } from '#lib/server/oauth.ts';
import { answer, preflight } from '#lib/server/oauthHttp.ts';
import type { RequestHandler } from './$types';

/** RFC 9728: which authorization server protects /mcp. */
export const GET: RequestHandler = ({ url }) => answer(resourceMetadata(originOf(url)));
export const OPTIONS: RequestHandler = () => preflight();

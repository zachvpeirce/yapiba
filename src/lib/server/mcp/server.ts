/**
 * The MCP server for one request. It lists only the tools the caller's scopes allow, runs them
 * through `tools.ts`, and records each call with `audit` (names and counts, never words).
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { ZodError, type ZodObject } from 'zod';
import { hasScope, type Principal } from '../access.ts';
import { audit } from '../audit.ts';
import type { Db } from '../db/index.ts';
import { getBuildInfo } from '../version.ts';
import { Denied, TOOLS } from './tools.ts';

const NAME = 'yapiba';

function say(result: unknown, isError = false) {
	return { content: [{ type: 'text' as const, text: JSON.stringify(result) }], isError };
}

export function buildServer(db: Db, who: Principal): McpServer {
	const server = new McpServer({ name: NAME, version: getBuildInfo().version });
	for (const [name, tool] of Object.entries(TOOLS)) {
		if (tool.scope && !hasScope(who, tool.scope)) continue;
		server.registerTool(
			name,
			{
				description: tool.about,
				// The whole schema, not its shape: a strict one then refuses a field it does not
				// name instead of dropping it and reporting success.
				inputSchema: tool.input as ZodObject,
				annotations: {
					readOnlyHint: !('write' in tool),
					destructiveHint: 'destructive' in tool && !!tool.destructive,
					openWorldHint: 'external' in tool && !!tool.external
				}
			},
			async (input: unknown) => {
				const action = `mcp.${name}`;
				try {
					const result = await tool.run(db, who, input);
					await audit(db, { who, action, result: 'ok' });
					return say(result);
				} catch (err) {
					const denied = err instanceof Denied;
					await audit(db, { who, action, result: denied ? 'denied' : 'failed' });
					if (denied) return say({ error: err.message }, true);
					if (err instanceof ZodError) return say({ error: 'The input does not fit.' }, true);
					// Nothing else is told: an error could carry a row of someone's data.
					return say({ error: 'That did not work.' }, true);
				}
			}
		);
	}
	return server;
}

/** One request, start to finish. No session is kept, so a restart loses nothing. */
export async function handleMcp(request: Request, db: Db, who: Principal): Promise<Response> {
	const server = buildServer(db, who);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true
	});
	await server.connect(transport);
	try {
		return await transport.handleRequest(request);
	} finally {
		await transport.close();
		await server.close();
	}
}

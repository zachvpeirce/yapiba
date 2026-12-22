/**
 * Who can be next to act on a task: you, a local agent, or an agent added for MCP.
 * Direct write or send capabilities are controlled separately via explicit MCP scopes or YAML rules.
 */
export const ME = 'me';

export type Agent = { id: string; name: string; does: string };

/** Agents the owner has added, filled in when the records load. None exist until one is added. */
export const AGENTS: Agent[] = [];

export function setConfiguredAgents(configured: Agent[]) {
	const seen = new Set<string>();
	AGENTS.splice(0, AGENTS.length, ...configured.filter((a) => !seen.has(a.id) && seen.add(a.id)));
}

export const assigneeName = (id: string) =>
	id === ME ? 'Me' : (AGENTS.find((a) => a.id === id)?.name ?? 'Removed agent');

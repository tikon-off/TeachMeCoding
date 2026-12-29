import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { Tool } from '@earendil-works/pi-ai';
import type { McpApproval, McpService } from '../extensions/mcp.js';
import type { SearchService } from '../extensions/search.js';
import { createWebFetchTool, type WebFetchOptions } from '../extensions/web-fetch.js';
import type { WebFetchAccess } from '../extensions/web-access.js';
import { BusinessError } from '../modules/learning.js';
import { readTools } from './read-tools.js';
import type { ReadScope } from './read-scope.js';
import type { Library } from '../modules/library.js';

export interface PreparedTools {
  tools: AgentTool[];
  declarations: Tool[];
  inventory: { name: string; source: 'scenario' | 'skills-read' | 'mcp' | 'search' | 'web-fetch' | 'library' | 'bash' }[];
}

/** Assemble once per run; providers retain their own configuration and execution lifecycle. */
export async function prepareTools(input: {
  scenarioTools: AgentTool[];
  cwd: () => string;
  /** What the read tools may open; without it only `cwd`. */
  scope?: ReadScope;
  hasSkills: boolean;
  mcp?: Pick<McpService, 'tools'>;
  /** How calls to servers the learner has not trusted are decided, owned by the host for this run's conversation. */
  mcpApproval?: McpApproval;
  search?: Pick<SearchService, 'tools'>;
  webFetch?: WebFetchOptions;
  /** Which sites `web_fetch` may open without asking, decided by the host for this run's conversation. */
  webFetchAccess?: WebFetchAccess;
  library?: Pick<Library, 'tools'>;
  /** The Agent's Bash tool, built by the runtime because it needs the run's approval context. */
  bash?: AgentTool;
  signal: AbortSignal;
}): Promise<PreparedTools> {
  input.signal.throwIfAborted();
  const external = await input.mcp?.tools(input.signal, input.mcpApproval) ?? [];
  input.signal.throwIfAborted();
  const reads = input.hasSkills || input.library ? readTools(input.cwd(), input.scope)
    .filter((tool) => !input.scenarioTools.some((existing) => existing.name === tool.name)) : [];
  const search = await input.search?.tools(input.signal) ?? [];
  input.signal.throwIfAborted();
  const groups = [
    { source: 'scenario', tools: input.scenarioTools },
    { source: input.library ? 'library' : 'skills-read', tools: reads },
    { source: 'library', tools: input.library?.tools() ?? [] },
    { source: 'bash', tools: input.bash ? [input.bash] : [] },
    { source: 'mcp', tools: external },
    { source: 'search', tools: search },
    { source: 'web-fetch', tools: [createWebFetchTool(input.webFetch, input.webFetchAccess)] },
  ] as const;
  const tools = groups.flatMap((group) => group.tools);
  const inventory = groups.flatMap((group) => group.tools.map(({ name }) => ({ name, source: group.source })));
  const names = new Map<string, PreparedTools['inventory'][number]['source']>();
  for (const { name, source } of inventory) {
    const previous = names.get(name);
    if (previous !== undefined) throw new BusinessError(422, { code: 'TOOL_NAME_CONFLICT' });
    names.set(name, source);
  }
  return {
    tools,
    declarations: tools.map(({ name, description, parameters, outputSchema }) => ({ name, description, parameters, ...(outputSchema ? { outputSchema } : {}) })),
    inventory,
  };
}

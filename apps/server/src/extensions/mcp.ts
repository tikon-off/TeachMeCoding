import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { McpClient, StdioTransport, StreamableHttpTransport, toLlmContent, type LlmContent, type McpTransport } from '@earendil-works/pi-mcp';
import { Type } from '@earendil-works/pi-ai';
import type { AgentTool } from '@earendil-works/pi-agent-core';
import { escapeHiddenText, mcpConfigurationSchema, toolProposalLimits, mcpServerEntrySchema, type ActionProposal, type McpConfiguration, type McpSettings, type McpServerConfiguration } from '@remind-me-how-to-code/contracts';
import { terminalEnvironment } from '../runtime/terminal-env.js';
import { BusinessError } from '../modules/learning.js';

const mask = '••••••••';
function hasEnvironmentReference(config: McpServerConfiguration) {
  return [...Object.values(config.env ?? {}), ...Object.values(config.headers ?? {})].some((value) => /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(value));
}
/** A stdio server starts in an absolute folder or one under the learner's home; anything relative is refused. */
const validWorkingDirectory = (cwd?: string) => cwd === undefined || cwd.startsWith('~/') || isAbsolute(cwd);
const maxResultText = 50_000;
const maxImageBytes = 1_000_000, maxImagesTotalBytes = 2_000_000;
/** One tool result must not fill the model's context: keep the first 50,000 characters, and images up to 1 MB each and 2 MB together. */
function limitResult(content: LlmContent[], structured: Record<string, unknown> | undefined) {
  let remaining = maxResultText, imageBudget = maxImagesTotalBytes, textCut = false, imageCut = false;
  const kept: LlmContent[] = [];
  for (const block of content) {
    if (block.type === 'image') {
      const bytes = block.data.length * 0.75;
      if (bytes > maxImageBytes || bytes > imageBudget) { imageCut = true; kept.push({ type: 'text', text: '[An image was omitted: images are limited to 1 MB each and 2 MB per result.]' }); }
      else { imageBudget -= bytes; kept.push(block); }
    } else if (block.text.length <= remaining) { remaining -= block.text.length; kept.push(block); }
    else {
      textCut = true;
      if (remaining > 0) kept.push({ type: 'text', text: block.text.slice(0, remaining) });
      remaining = 0;
    }
  }
  const structuredContent = structured && JSON.stringify(structured).length <= maxResultText ? structured : undefined;
  const structuredCut = structured !== undefined && !structuredContent;
  if (textCut) kept.push({ type: 'text', text: `[The MCP result was cut: only the first ${maxResultText.toLocaleString('en-US')} characters of text were kept.]` });
  else if (structuredCut) kept.push({ type: 'text', text: `[The structured copy of the MCP result was left out because it is longer than ${maxResultText.toLocaleString('en-US')} characters.]` });
  return { content: kept, structuredContent, cut: textCut || imageCut || structuredCut };
}
/**
 * How the host decides for one MCP call. Both members are owned by the host: the model's tool arguments never reach them, so the
 * model cannot grant itself approval or switch the conversation to autonomous.
 */
export interface McpApproval {
  /** The conversation's autonomous switch, read again for every call. */
  autonomous: () => boolean;
  /**
   * Puts the call in front of the learner and resolves once it is settled (approved, rejected, expired or cancelled). Absent when the
   * run has no conversation that could answer.
   */
  propose?: (call: { server: string; tool: string; arguments: string }, signal: AbortSignal) => Promise<ActionProposal>;
}
const rejected = 'The learner rejected this MCP tool call, so it was not run. That is a normal answer, not an error. Do not retry it, do not call it again with other arguments, and do not reach the same result another way (another tool, another server or a command). Continue without it, or ask the learner what they would like instead.';
const unanswered = 'The learner did not answer in time, so this MCP tool call was not run. Do not try again unprompted; ask the learner in your reply if you still need it.';
const unavailable = 'This MCP tool call needs the learner\'s approval, but this run has no conversation to ask. It was not run. Leave the step to the learner.';
const cancelled = 'The MCP tool call was cancelled before the learner answered.';
const tooLarge = 'This MCP tool call is too large to show the learner, so no question was asked and it was not run. Do not retry it with the same content. Send less data in smaller calls, or leave the step to the learner.';
type Connection = { config: McpServerConfiguration; status: McpSettings['servers'][number]; client: McpClient;
  /** The server's tools as they run once a call is allowed; `tools()` puts the learner's approval in front of them. */
  tools: { remote: string; tool: AgentTool }[]; ready: Promise<void>;
  /** Still connecting after a run's wait window ended: later runs do not wait for it again. */
  slow?: boolean };

export function mcpToolName(server: string, tool: string) {
  const identity = JSON.stringify([server, tool]);
  const suffix = createHash('sha256').update(identity).digest('hex').slice(0, 12);
  return `mcp__${server}__${tool}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 51) + `_${suffix}`;
}

/** Owns app-configured connections, not Pi's session/extension runtime. */
export class McpService {
  private configuration: McpConfiguration;
  private connections = new Map<string, Connection>();
  private writes: Promise<unknown> = Promise.resolve();
  private closed = false;
  constructor(private path: string, private options: {
    cwd: string; transport?: (config: McpServerConfiguration) => McpTransport;
    /** How long a run waits for servers that are still connecting before it goes on without them. */
    connectWaitMs?: number;
  }) {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) throw new Error('MCP config must be a regular file.');
    this.configuration = info ? mcpConfigurationSchema.parse(JSON.parse(readFileSync(path, 'utf8'))) : { mcpServers: {} };
  }
  private transport(config: McpServerConfiguration): McpTransport {
    if (this.options.transport) return this.options.transport(config);
    if (config.url) return new StreamableHttpTransport({ url: config.url, headers: config.headers });
    const cwd = config.cwd?.startsWith('~/') ? resolve(homedir(), config.cwd.slice(2)) : config.cwd ?? this.options.cwd;
    return new StdioTransport({ command: config.command!, args: config.args, cwd, inheritEnv: false,
      env: { ...terminalEnvironment(process.env), ...config.env }, stderr: 'pipe' });
  }
  start() {
    if (this.closed) return;
    for (const [name, config] of Object.entries(this.configuration.mcpServers)) {
      if (this.connections.has(name)) continue;
      const client = new McpClient({ name: 'remind-me-how-to-code', version: '1.0.0', requestTimeoutMs: (config.timeout ?? 60) * 1000 });
      const connection: Connection = { config, client, tools: [], ready: Promise.resolve(),
        status: { name, state: config.enabled === false ? 'disabled' : 'connecting', error: null, tools: [] } };
      this.connections.set(name, connection);
      if (config.enabled === false) continue;
      if (hasEnvironmentReference(config)) {
        connection.status.state = 'failed'; connection.status.error = { code: 'MCP_ENV_REFERENCE_UNSUPPORTED' };
        continue;
      }
      if (!validWorkingDirectory(config.cwd)) {
        connection.status.state = 'failed'; connection.status.error = { code: 'MCP_CWD_INVALID' };
        continue;
      }
      client.onClose(() => {
        if (connection.status.state === 'connected') {
          connection.status.state = 'failed'; connection.status.error = { code: 'MCP_DISCONNECTED' }; connection.tools = [];
        }
      });
      const discover = async () => {
        const discovered = client.serverCapabilities?.tools ? await client.listTools() : [];
        if (this.closed || this.connections.get(name) !== connection) return;
        connection.tools = discovered.map((tool) => ({ remote: tool.name, tool: {
          name: mcpToolName(name, tool.name), label: `${name} · ${tool.title ?? tool.name}`,
          description: `[MCP ${name}/${tool.name}] ${tool.description ?? ''}`,
          parameters: Type.Unsafe<Record<string, unknown>>({ ...tool.inputSchema, type: 'object', properties: tool.inputSchema.properties ?? {} }),
          ...(tool.outputSchema ? { outputSchema: Type.Unsafe(tool.outputSchema) } : {}),
          execute: async (_id, args, signal, onUpdate) => {
            try {
              const result = await client.callTool(tool.name, args as Record<string, unknown>, { signal, timeoutMs: (config.timeout ?? 60) * 1000,
                onProgress: (progress) => onUpdate?.({ content: [{ type: 'text', text: progress.message ?? 'The MCP tool is running.' }], details: {} }) });
              const limited = limitResult(toLlmContent(result), result.structuredContent);
              return { content: limited.content, ...(limited.structuredContent ? { structuredContent: JSON.parse(JSON.stringify(limited.structuredContent)) } : {}),
                isError: result.isError === true, details: { sources: [{ kind: 'mcp', server: name, tool: tool.name }], ...(limited.cut ? { truncated: true } : {}) } };
            } catch {
              // Never copy transport error bodies, headers, env or stderr into a transcript.
              throw new Error(signal?.aborted ? 'The MCP call was cancelled.' : `MCP ${name}/${tool.name} call failed; check the server connection.`);
            }
          },
        } as AgentTool }));
        connection.status.tools = discovered.map((tool) => ({ name: tool.name, agentName: mcpToolName(name, tool.name), description: tool.description ?? '' }));
      };
      client.onNotification('notifications/tools/list_changed', () => {
        void discover().catch(() => {
          connection.status.error = { code: 'MCP_TOOLS_REFRESH_FAILED' };
        });
      });
      connection.ready = (async () => {
        try {
          await client.connect(this.transport(config));
          await discover();
          if (!this.closed && this.connections.get(name) === connection) connection.status.state = 'connected';
        } catch {
          connection.status.state = 'failed'; connection.status.error = { code: 'MCP_CONNECTION_FAILED' };
          await client.close();
        }
      })();
    }
  }
  settings(): McpSettings {
    const configuration = structuredClone(this.configuration);
    for (const config of Object.values(configuration.mcpServers)) for (const key of ['env', 'headers'] as const) {
      if (config[key]) config[key] = Object.fromEntries(Object.entries(config[key]).map(([name, value]) => [name, value ? mask : value]));
    }
    return { configuration, servers: Object.keys(configuration.mcpServers).flatMap((name) => {
      const entry = this.connections.get(name);
      return entry ? [structuredClone(entry.status)] : [];
    }) };
  }
  /** Puts the approval rules of this run in front of one tool. The trust switch is read from the saved configuration at every call. */
  private gated(entry: Connection, remote: string, tool: AgentTool, approval?: McpApproval): AgentTool {
    const server = entry.status.name;
    return { ...tool,
      description: `${tool.description} A call may wait for the learner to approve it in the interface. A rejection is a normal outcome: the call did not run, so respect it, never retry it or reach the same result another way, and continue or ask the learner.`,
      execute: async (id, args, signal, onUpdate) => {
        const trusted = this.connections.get(server) === entry && this.configuration.mcpServers[server]?.trusted === true;
        if (!trusted && !approval?.autonomous()) {
          if (!approval?.propose) return { content: [{ type: 'text', text: unavailable }], details: {} };
          // The card shows all of this and never a part: what cannot be shown whole is not sent, and nobody is asked about it.
          const call = { server: escapeHiddenText(server, false), tool: escapeHiddenText(remote, false), arguments: escapeHiddenText(JSON.stringify(args ?? {}, null, 2)) };
          if (call.server.length > toolProposalLimits.server || call.tool.length > toolProposalLimits.tool || call.arguments.length > toolProposalLimits.arguments) {
            return { content: [{ type: 'text', text: tooLarge }], details: {} };
          }
          const proposal = await approval.propose(call, signal ?? new AbortController().signal);
          signal?.throwIfAborted();
          if (proposal.state !== 'succeeded') {
            return { content: [{ type: 'text', text: proposal.state === 'rejected' ? rejected : proposal.state === 'expired' ? unanswered : cancelled }], details: {} };
          }
        }
        return tool.execute(id, args, signal, onUpdate);
      } };
  }
  async tools(signal?: AbortSignal, approval?: McpApproval): Promise<AgentTool[]> {
    this.start();
    const selected = [...this.connections.values()];
    signal?.throwIfAborted();
    // A server that hangs while starting must not hold up the run: use the ones that are ready, the rest join later runs.
    // One that already outlived a wait window is not waited for again.
    const waiting = selected.filter((entry) => !entry.slow);
    await new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', cancel); };
      const cancel = () => { done(); reject(signal?.reason); };
      const timer = setTimeout(() => {
        done();
        for (const entry of waiting) if (entry.status.state === 'connecting') entry.slow = true;
        resolve();
      }, this.options.connectWaitMs ?? 5000);
      signal?.addEventListener('abort', cancel, { once: true });
      void Promise.all(waiting.map((entry) => entry.ready)).then(() => { done(); resolve(); }, (error) => { done(); reject(error); });
    });
    return selected.filter((entry) => this.connections.get(entry.status.name) === entry && entry.status.state === 'connected')
      .flatMap((entry) => entry.tools.map(({ remote, tool }) => this.gated(entry, remote, tool, approval)));
  }
  /**
   * Whether a saved server still points at what the stored one did. The target is what a secret would be handed to and what the learner
   * trusted: the address, or the command with its arguments, folder and any other environment entry (a changed PATH or NODE_OPTIONS runs
   * different code with the same token). A masked environment value stands for the stored one and is left out.
   */
  private sameTarget(config: McpServerConfiguration, previous?: McpServerConfiguration) {
    const hidden = new Set(Object.entries(config.env ?? {}).filter(([, value]) => value === mask).map(([key]) => key));
    const visibleEnv = (env?: Record<string, string>) => JSON.stringify(Object.entries(env ?? {})
      .filter(([key, value]) => !hidden.has(key) && value !== mask).sort(([a], [b]) => a.localeCompare(b)));
    return previous !== undefined && config.url === previous.url && config.command === previous.command
      && JSON.stringify(config.args ?? []) === JSON.stringify(previous.args ?? []) && config.cwd === previous.cwd
      && visibleEnv(config.env) === visibleEnv(previous.env);
  }
  /** A masked value stands for the stored secret only while the server it was saved for is unchanged. */
  private restoreSecrets(config: McpServerConfiguration, sameTarget: boolean, previous?: McpServerConfiguration) {
    for (const field of ['env', 'headers'] as const) for (const [key, value] of Object.entries(config[field] ?? {})) if (value === mask) {
      const original = sameTarget ? previous?.[field]?.[key] : undefined;
      if (original === undefined) throw new BusinessError(400, { code: 'MCP_SECRET_REQUIRED' });
      config[field]![key] = original;
    }
  }
  private write(update: () => McpConfiguration): Promise<McpSettings> {
    const operation = this.writes.then(async () => {
      if (this.closed) throw new BusinessError(503, { code: 'SERVICE_CLOSING' });
      const parsed = mcpConfigurationSchema.parse(update());
      for (const [name, config] of Object.entries(parsed.mcpServers)) {
        const previous = this.configuration.mcpServers[name];
        if (!validWorkingDirectory(config.cwd) && config.cwd !== previous?.cwd) throw new BusinessError(400, { code: 'MCP_CWD_INVALID' });
        if (hasEnvironmentReference(config) && (JSON.stringify(config.env) !== JSON.stringify(previous?.env)
          || JSON.stringify(config.headers) !== JSON.stringify(previous?.headers))) {
          throw new BusinessError(400, { code: 'MCP_ENV_REFERENCE_UNSUPPORTED' });
        }
      }
      const temporary = `${this.path}.tmp`;
      rmSync(temporary, { force: true });
      writeFileSync(temporary, JSON.stringify(parsed, null, 2), { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.path);
      this.configuration = parsed;
      await Promise.all([...this.connections].map(async ([name, entry]) => {
        // The trust switch does not change the connection: it is read from the saved configuration for every call.
        const connection = (config?: McpServerConfiguration) => JSON.stringify(config && { ...config, trusted: undefined });
        if (connection(entry.config) === connection(parsed.mcpServers[name])) return;
        this.connections.delete(name); await entry.client.close();
      }));
      this.start();
      return this.settings();
    });
    this.writes = operation.catch(() => undefined);
    return operation;
  }
  saveServer(raw: unknown, previousName?: string): Promise<McpSettings> {
    const entry = mcpServerEntrySchema.parse(raw);
    return this.write(() => {
      const servers = this.configuration.mcpServers;
      if (previousName !== undefined && !Object.hasOwn(servers, previousName)) throw new BusinessError(404, { code: 'MCP_SERVER_NOT_FOUND' });
      if (entry.name !== previousName && Object.hasOwn(servers, entry.name)) throw new BusinessError(409, { code: 'MCP_SERVER_NAME_CONFLICT' });
      const previous = previousName === undefined ? undefined : servers[previousName];
      const unchanged = this.sameTarget(entry.configuration, previous);
      this.restoreSecrets(entry.configuration, unchanged, previous);
      // Trust was given to the program or address that was there. A different target (also through pasted JSON that still says
      // `trusted`) starts untrusted; the learner turns it on again in a save of its own. A new server may be trusted when added.
      if (previous?.trusted === true && !unchanged) delete entry.configuration.trusted;
      const next = { ...servers };
      if (previousName !== undefined && previousName !== entry.name) delete next[previousName];
      next[entry.name] = entry.configuration;
      return { mcpServers: next };
    });
  }
  removeServer(name: string): Promise<McpSettings> {
    return this.write(() => {
      if (!Object.hasOwn(this.configuration.mcpServers, name)) throw new BusinessError(404, { code: 'MCP_SERVER_NOT_FOUND' });
      const next = { ...this.configuration.mcpServers }; delete next[name];
      return { mcpServers: next };
    });
  }
  reconnect(name: string): Promise<McpSettings> {
    const operation = this.writes.then(async () => {
      if (this.closed) throw new BusinessError(503, { code: 'SERVICE_CLOSING' });
      if (!Object.hasOwn(this.configuration.mcpServers, name)) throw new BusinessError(404, { code: 'MCP_SERVER_NOT_FOUND' });
      const old = [...this.connections].filter(([server]) => server === name);
      await Promise.all(old.map(async ([server, entry]) => { this.connections.delete(server); await entry.client.close(); }));
      this.start(); return this.settings();
    });
    this.writes = operation.catch(() => undefined);
    return operation;
  }
  async close() {
    this.closed = true;
    await this.writes;
    await Promise.all([...this.connections.values()].map((entry) => entry.client.close()));
    this.connections.clear();
  }
}

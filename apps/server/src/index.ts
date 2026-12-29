import { serve } from '@hono/node-server';
import { legacyEnvironmentWarnings, removedHostWarning, startupEnvironment } from '@remind-me-how-to-code/contracts/startup';
import { listenHost, serverConfig } from './config/server.js';
import { createApp } from './http/app.js';
import { createLocalAccess, terminalUpgradeGate } from './http/local-access.js';
import { openDataDirectory, prepareDataDirectory } from './storage/data-directory.js';
import { Learning } from './modules/learning.js';
import { Projects } from './modules/projects.js';
import { FileCredentialStore } from './models/credentials.js';
import { ModelService } from './models/service.js';
import { TeachingRuntime } from './agents/runtime.js';
import { join } from 'node:path';
import { Terminals } from './runtime/terminals.js';
import { Actions } from './modules/actions.js';
import { Executions } from './modules/executions.js';
import { McpService } from './extensions/mcp.js';
import { SkillService } from './extensions/skills.js';
import { SearchService } from './extensions/search.js';
import { codexAuthSource } from './extensions/codex-search.js';
import { Library } from './modules/library.js';
import { configureLogger, log, parseLogLevel } from './logging/logger.js';

try {
  const environment = startupEnvironment();
  const hostWarning = removedHostWarning();
  if (hostWarning) console.warn(hostWarning);
  for (const line of legacyEnvironmentWarnings()) console.warn(line);
  configureLogger(parseLogLevel(environment.RMHTC_LOG_LEVEL));
  const config = serverConfig(environment);
  const { port } = config;
  const data = openDataDirectory(prepareDataDirectory(environment));
  const access = createLocalAccess(config);
  const credentials = new FileCredentialStore(join(data.root, 'credentials.json'));
  let models: ModelService | null = null;
  try {
    models = new ModelService(data.db, { credentials });
    await models.refresh();
  } catch (error) { log.warn('Model configuration is unavailable.', error); /* It must not block saved learning data. */ }
  let mcp: McpService | undefined, skills: SkillService | undefined, search: SearchService | undefined;
  try { mcp = new McpService(join(data.root, 'mcp.json'), { cwd: data.root }); mcp.start(); }
  catch (error) { log.warn('MCP is unavailable.', error); /* Invalid MCP files remain untouched and their settings API reports unavailable. */ }
  try { skills = new SkillService(data.db, data.root); }
  catch (error) { log.warn('Skills are unavailable.', error); /* Preserve unreadable Skills configuration, rather than resetting it. */ }
  try { search = new SearchService(join(data.root, 'search.json'), {
    ...(models ? { codex: codexAuthSource(models.models, credentials) } : {}),
  }); }
  catch (error) { log.warn('Search is unavailable.', error); /* Invalid search configuration must not block learning or other settings. */ }
  const learning = new Learning(data.db);
  let library: Library | undefined;
  try { library = new Library(data.root); }
  catch (error) { log.warn('The document library is unavailable.', error); /* Keep saved learning accessible. */ }
  const projects = new Projects(data.root);
  const terminals = new Terminals((space) => projects.root(space));
  const actions = new Actions(learning, projects);
  const executions = new Executions(learning);
  const agents = new TeachingRuntime(learning, models, {
    actions, executions, mcp, skills, search, library,
    projectDirectory: (space) => projects.root(space),
    debugDirectory: environment.RMHTC_AGENT_DEBUG_SNAPSHOTS === '1' ? join(data.root, 'agent-debug') : undefined,
  });
  const server = serve({ fetch: createApp(access, learning, projects, agents, models ?? undefined, mcp, skills, search, library).fetch, hostname: listenHost, port }, () => {
    console.log(`Remind Me How To Code listening on http://${listenHost}:${port}`);
  });
  server.on('upgrade', terminalUpgradeGate(access, terminals, (space) => learning.space(space)));
  const close = () => Promise.all([agents.close(), terminals.close(), actions.close(), executions.close(), mcp?.close(), skills?.close(), search?.close(), library?.close()]).then(() => models?.close());
  server.on('error', () => {
    void close().finally(() => data.close());
    console.error('Cannot start local server. Check whether PORT is already in use.');
    process.exitCode = 1;
  });
  server.on('close', () => { void close().finally(() => data.close()); });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void close().finally(() => server.close()); });
} catch (error) {
  if (error instanceof Error && error.message.startsWith('RMHTC_LOG_LEVEL')) console.error(error.message);
  else {
    console.error('Cannot open local data. Check RMHTC_DATA_DIR, directory permissions and database version.');
    log.error('Startup failed.', error);
    if (error instanceof Error && (error.message.startsWith('Database ') || error.message.startsWith('Data ') || error.message.startsWith('RMHTC_DATA_DIR') || error.message.startsWith('RMHTC_PREVIEW_ORIGIN') || error.message.startsWith('Startup .env'))) console.error(error.message);
  }
  process.exitCode = 1;
}

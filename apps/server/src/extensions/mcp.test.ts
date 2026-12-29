import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, lstatSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StdioTransport } from '@earendil-works/pi-mcp';
import { Agent } from '@earendil-works/pi-agent-core';
import { McpService, mcpToolName } from './mcp.js';
import { reply, response, teachingModel, syntheticSource } from '../agents/test-support.js';
import { TeachingRuntime } from '../agents/runtime.js';
import { Learning } from '../modules/learning.js';
import { openDatabase } from '../storage/database.js';

const fixture = fileURLToPath(new URL('../../../../tests/fixtures/mcp-server.mjs', import.meta.url));
/** Most tests here are about the connection, not about asking: the server is trusted, so its calls run at once. */
const config = { command: process.execPath, args: [fixture], trusted: true };
const temporary = () => realpathSync(mkdtempSync(join(tmpdir(), 'rmhtc-mcp-')));
/** Adds servers one by one through the per-server path the Settings page uses. */
async function seed(service: McpService, servers: Record<string, object>) {
  for (const [name, configuration] of Object.entries(servers)) await service.saveServer({ name, configuration });
}

test('failed MCP connections expose semantic status without stderr or credentials and reconnect clears the error', async () => {
  const root = temporary();
  const service = new McpService(join(root, 'mcp.json'), { cwd: root });
  try {
    await seed(service, { broken: { command: process.execPath,
      args: ['-e', 'process.stderr.write("PRIVATE-MCP-RESPONSE " + process.env.TOKEN); process.exit(1)'],
      env: { TOKEN: 'synthetic-private-mcp-key' } } });
    assert.deepEqual(await service.tools(), []);
    const failed = service.settings().servers[0]!;
    assert.equal(failed.state, 'failed');
    assert.deepEqual(failed.error, { code: 'MCP_CONNECTION_FAILED' });
    assert.equal('errorDetail' in failed, false);
    assert.deepEqual(failed.tools, []);
    assert.doesNotMatch(JSON.stringify(failed), /PRIVATE-MCP-RESPONSE|synthetic-private-mcp-key|process\.stderr/);
    assert.equal(service.settings().configuration.mcpServers.broken!.env!.TOKEN, '••••••••');
    await service.saveServer({ name: 'broken', configuration: config }, 'broken');
    assert.equal((await service.tools()).length, 4);
    const connected = service.settings().servers[0]!;
    assert.equal(connected.state, 'connected');
    assert.equal(connected.error, null);
    assert.equal('errorDetail' in connected, false);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('real stdio tools preserve schemas, structured content, error state and cancellation', async () => {
  const root = temporary();
  const service = new McpService(join(root, 'mcp.json'), { cwd: root });
  try {
    await seed(service, { arithmetic: config });
    const tools = await service.tools();
    assert.equal(service.settings().servers[0]!.state, 'connected');
    assert.equal(tools.length, 4);
    const subtract = tools.find((tool) => tool.name === mcpToolName('arithmetic', 'subtract'))!;
    const result = await subtract.execute('a', { left: 19, right: 7 });
    assert.deepEqual(result.structuredContent, { difference: 12 });
    assert.deepEqual(result.content, [{ type: 'text', text: '12' }]);
    assert.equal(result.isError, false);
    const failure = await tools.find((tool) => tool.name === mcpToolName('arithmetic', 'fail'))!.execute('b', {});
    assert.equal(failure.isError, true);
    const controller = new AbortController();
    const waiting = tools.find((tool) => tool.name === mcpToolName('arithmetic', 'wait'))!.execute('c', {}, controller.signal);
    controller.abort();
    await assert.rejects(waiting, /cancelled/);
    // The server remains usable after one cancelled request.
    assert.deepEqual((await subtract.execute('d', { left: 4, right: 9 })).structuredContent, { difference: -5 });
    let requests = 0;
    const agent = new Agent({ initialState: { model: teachingModel, tools }, streamFn: () => {
      requests++;
      return response(requests === 1 ? reply([{ type: 'toolCall', id: 'invalid', name: subtract.name, arguments: { left: 'not a number', right: 7 } }], 'toolUse')
        : reply([{ type: 'text', text: 'The invalid arguments were rejected.' }]));
    } });
    await agent.prompt('invalid');
    const rejected = agent.state.messages.find((m) => m.role === 'toolResult');
    assert.ok(rejected?.role === 'toolResult' && rejected.isError, 'Pi must validate the dynamic MCP schema, not only the fixture server');
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('teaching runtime exposes MCP tools on every turn and records their native results', async () => {
  const root = temporary(), db = openDatabase(':memory:');
  const mcp = new McpService(join(root, 'mcp.json'), { cwd: root });
  let calls = 0;
  const tool = mcpToolName('arithmetic', 'subtract');
  const agents = new TeachingRuntime(new Learning(db), syntheticSource, { mcp, stream: (_model, context) => {
    const system = context.messages.find((m) => m.role === 'system'); assert.ok(system?.role === 'system');
    assert.ok(system.toolsAdded?.some((t) => t.name === tool));
    assert.ok(system.toolsAdded?.some((t) => t.name === 'submit_requirement_draft'));
    if (++calls === 1) return response(reply([{ type: 'toolCall', id: 'mcp-call', name: tool, arguments: { left: 31, right: 14 } }], 'toolUse'));
    const result = context.messages.find((m) => m.role === 'toolResult' && m.toolName === tool);
    assert.ok(result?.role === 'toolResult'); assert.equal(result.isError, false);
    assert.deepEqual(result.content, [{ type: 'text', text: '17' }]);
    return response(reply([{ type: 'text', text: '31 − 14 = 17' }]));
  } });
  try {
    await seed(mcp, { arithmetic: config });
    const space = agents.createSpace(randomUUID(), { name: 'Arithmetic', goal: 'Use the subtract tool.' });
    const run = space.runs[0]!; await agents.idle(run.id);
    assert.equal(agents.get(space.id, run.id).state, 'succeeded');
    assert.equal(calls, 2);
    const messages = db.prepare('SELECT value FROM agent_messages WHERE run_id=?').all(run.id) as { value: string }[];
    assert.ok(messages.map((row) => JSON.parse(row.value)).some((m) => m.role === 'toolResult' && m.toolName === tool && !m.isError));
    assert.ok(agents.events(space.id, run.id).events.some((event) => event.data.type === 'tool' && event.data.name === tool && event.data.phase === 'start'));
  } finally { await Promise.all([agents.close(), mcp.close()]); db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('configuration survives reopening, masks secrets, and disabled servers never spawn', async () => {
  const root = temporary(), path = join(root, 'mcp.json');
  const previousAmbient = process.env.RMHTC_AMBIENT_SECRET;
  process.env.RMHTC_AMBIENT_SECRET = 'ambient-secret-must-not-reach-child';
  let service = new McpService(path, { cwd: root });
  try {
    await seed(service, { local: { ...config, env: { RMHTC_FIXTURE_TOKEN: 'explicit-env-token' } },
      disabled: { command: '/does/not/exist', env: { KEY: 'synthetic-private-key' }, enabled: false } });
    const saved = service.settings();
    assert.ok(!JSON.stringify(saved).includes('synthetic-private-key'));
    assert.equal(saved.configuration.mcpServers.disabled!.env!.KEY, '••••••••');
    const environment = (await service.tools()).find((tool) => tool.name === mcpToolName('local', 'environment'))!;
    const result = await environment.execute('env', {});
    assert.equal(result.content[0]!.type, 'text');
    if (result.content[0]!.type === 'text') assert.deepEqual(JSON.parse(result.content[0]!.text), { explicit: 'explicit-env-token', ambient: null, cwd: root });
    assert.equal(lstatSync(path).mode & 0o777, 0o600);
    for (const [name, configuration] of Object.entries(service.settings().configuration.mcpServers)) await service.saveServer({ name, configuration }, name);
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).mcpServers.disabled.env.KEY, 'synthetic-private-key', 'masked round-trip must not overwrite a credential');
    await service.close();
    service = new McpService(path, { cwd: root });
    assert.equal((await service.tools()).length, 4);
    assert.equal(service.settings().servers.find((server) => server.name === 'disabled')!.state, 'disabled');
    await assert.rejects(async () => service.saveServer({ name: 'bad', configuration: { command: 'node', url: 'http://localhost/mcp' } }));
    assert.equal((await service.tools()).length, 4, 'failed validation must preserve working configuration');
    for (const name of Object.keys(service.settings().configuration.mcpServers)) await service.removeServer(name);
    assert.deepEqual(await service.tools(), []);
  } finally {
    if (previousAmbient === undefined) delete process.env.RMHTC_AMBIENT_SECRET; else process.env.RMHTC_AMBIENT_SECRET = previousAmbient;
    await service.close(); rmSync(root, { recursive: true, force: true });
  }
});

test('HTTP authentication, discovery and calls use the real Streamable HTTP transport', async () => {
  const root = temporary();
  const requests: string[] = [];
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer synthetic-http-key');
    if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405).end(); return; }
    let body = ''; for await (const part of req) body += part;
    const message = JSON.parse(body); requests.push(message.method);
    if (!('id' in message)) { res.writeHead(202).end(); return; }
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-fixture', version: '1' } }
      : message.method === 'tools/list' ? { tools: [{ name: 'inspect', inputSchema: { type: 'object', properties: {} } }] }
        : { content: [], structuredContent: { transport: 'http' } };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const service = new McpService(join(root, 'mcp.json'), { cwd: root });
  try {
    await seed(service, { remote: { url: `http://127.0.0.1:${address.port}/mcp`, headers: { Authorization: 'Bearer synthetic-http-key' }, trusted: true } });
    const [tool] = await service.tools(); assert.ok(tool);
    const result = await tool.execute('http', {});
    assert.deepEqual(result.structuredContent, { transport: 'http' });
    assert.equal(result.content[0]?.type, 'text');
    if (result.content[0]?.type === 'text') assert.deepEqual(JSON.parse(result.content[0].text), { transport: 'http' });
    assert.ok(requests.includes('tools/call'));
  } finally { await service.close(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }); }
});

test('names remain distinct after sanitization/truncation and owned child processes exit', async () => {
  assert.notEqual(mcpToolName('same-a', 'same b'), mcpToolName('same_a', 'same-b'));
  assert.notEqual(mcpToolName('x'.repeat(100), 'a'), mcpToolName('x'.repeat(100), 'b'));
  assert.ok(mcpToolName('x'.repeat(100), 'y'.repeat(100)).length <= 64);
  const root = temporary(); let transport: StdioTransport | undefined;
  const service = new McpService(join(root, 'mcp.json'), { cwd: root,
    transport: (config) => transport = new StdioTransport({ command: config.command!, args: config.args, cwd: root, inheritEnv: false }) });
  try {
    await seed(service, { owned: config }); await service.tools();
    const pid = transport!.pid!; assert.ok(pid);
    await service.close();
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('single-server writes preserve concurrent additions and masked credentials through rename', async () => {
  const root = temporary(), path = join(root, 'mcp.json');
  const service = new McpService(path, { cwd: root });
  try {
    await Promise.all([
      service.saveServer({ name: 'docs', configuration: { url: 'https://example.invalid/mcp', enabled: false,
        headers: { Authorization: 'Bearer synthetic-rename-secret' }, timeout: 13 } }),
      service.saveServer({ name: 'files', configuration: { command: '/not-started', enabled: false, env: { TOKEN: 'synthetic-files-secret' } } }),
    ]);
    const before = service.settings().configuration.mcpServers;
    assert.deepEqual(Object.keys(before).sort(), ['docs', 'files']);
    await service.saveServer({ name: 'docs', configuration: { ...before.docs, timeout: 14 } }, 'docs');
    assert.deepEqual(service.settings().servers.map((server) => server.name), ['docs', 'files'], 'editing must not move a row to the end');
    await service.saveServer({ name: 'documentation', configuration: before.docs }, 'docs');
    const stored = JSON.parse(readFileSync(path, 'utf8')).mcpServers;
    assert.equal(stored.documentation.headers.Authorization, 'Bearer synthetic-rename-secret');
    assert.equal(stored.documentation.timeout, 13);
    assert.equal(stored.files.env.TOKEN, 'synthetic-files-secret');
    assert.equal(stored.docs, undefined);
    assert.ok(!JSON.stringify(service.settings()).includes('synthetic-rename-secret'));
    await assert.rejects(service.saveServer({ name: 'files', configuration: before.docs }, 'documentation'), { message: 'MCP_SERVER_NAME_CONFLICT' });
    await assert.rejects(service.saveServer({ name: 'new', configuration: before.docs }), { message: 'MCP_SECRET_REQUIRED' });
    await assert.rejects(service.saveServer({ name: 'missing', configuration: before.files }, 'missing'), { message: 'MCP_SERVER_NOT_FOUND' });
    await assert.rejects(service.removeServer('missing'), { message: 'MCP_SERVER_NOT_FOUND' });
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).mcpServers, stored, 'rejected writes must leave all servers unchanged');
    await service.removeServer('documentation');
    assert.deepEqual(Object.keys(service.settings().configuration.mcpServers), ['files']);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('reconnecting and deleting one server leaves the other live transport untouched', async () => {
  const root = temporary();
  const transports = new Map<string, StdioTransport[]>();
  const service = new McpService(join(root, 'mcp.json'), { cwd: root, transport: (entry) => {
    const name = entry.env!.FIXTURE_NAME!;
    const transport = new StdioTransport({ command: entry.command!, args: entry.args, cwd: root, inheritEnv: false });
    transports.set(name, [...transports.get(name) ?? [], transport]); return transport;
  } });
  try {
    for (const name of ['first', 'second']) await service.saveServer({ name, configuration: { ...config, env: { FIXTURE_NAME: name } } });
    await service.tools();
    const firstPid = transports.get('first')![0]!.pid!, secondPid = transports.get('second')![0]!.pid!;
    await assert.rejects(service.reconnect('missing'), { message: 'MCP_SERVER_NOT_FOUND' });
    await service.reconnect('first'); await service.tools();
    assert.equal(transports.get('first')!.length, 2);
    assert.equal(transports.get('second')!.length, 1);
    assert.equal(transports.get('second')![0]!.pid, secondPid);
    assert.throws(() => process.kill(firstPid, 0), /ESRCH/);
    const currentFirstPid = transports.get('first')![1]!.pid!;
    await service.removeServer('second');
    assert.throws(() => process.kill(secondPid, 0), /ESRCH/);
    assert.equal(transports.get('first')![1]!.pid, currentFirstPid);
    assert.equal((await service.tools()).length, 4);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('stopping during MCP initialization does not wait for the connection timeout', async () => {
  const root = temporary(), db = openDatabase(':memory:');
  const mcp = new McpService(join(root, 'mcp.json'), { cwd: root });
  let calls = 0;
  const agents = new TeachingRuntime(new Learning(db), syntheticSource, { mcp, stream: () => {
    calls++; return response(reply([{ type: 'text', text: 'should not be called' }]));
  } });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await seed(mcp, { hanging: { ...config, args: [fixture, '--hold-init'], timeout: 5 } });
    const space = agents.createSpace(randomUUID(), { name: 'Cancel', goal: 'Do not launch a model request.' });
    await new Promise<void>((resolve) => setImmediate(resolve));
    const run = space.runs[0]!;
    agents.stop(space.id, run.id);
    await Promise.race([agents.idle(run.id), new Promise((_resolve, reject) => { timeout = setTimeout(() => reject(new Error('Cancellation waited for MCP initialization.')), 1000); })]);
    assert.equal(agents.get(space.id, run.id).state, 'interrupted');
    assert.equal(calls, 0);
  } finally { clearTimeout(timeout); await Promise.all([agents.close(), mcp.close()]); db.close(); rmSync(root, { recursive: true, force: true }); }
});

test('legacy environment references fail only their server, reject new references and remain removable or repairable', async () => {
  const root = temporary(), path = join(root, 'mcp.json');
  writeFileSync(path, JSON.stringify({ mcpServers: {
    legacy: { ...config, env: { RMHTC_FIXTURE_TOKEN: '${SYNTHETIC_TOKEN}' } },
    healthy: config,
    disabled: { url: 'https://example.invalid/mcp', enabled: false, headers: { Authorization: 'Bearer ${HTTP_TOKEN}' } },
  } }));
  const service = new McpService(path, { cwd: root });
  try {
    assert.equal((await service.tools()).length, 4);
    const initial = service.settings();
    assert.deepEqual(initial.servers.find((server) => server.name === 'legacy')?.error, { code: 'MCP_ENV_REFERENCE_UNSUPPORTED' });
    assert.equal(initial.servers.find((server) => server.name === 'disabled')?.state, 'disabled');
    assert.doesNotMatch(JSON.stringify(initial), /SYNTHETIC_TOKEN|HTTP_TOKEN/);
    for (const [name, configuration] of Object.entries(initial.configuration.mcpServers)) await service.saveServer({ name, configuration }, name);
    await service.saveServer({ name: 'healthy', configuration: { ...config, timeout: 9 } }, 'healthy');
    const before = readFileSync(path, 'utf8');
    for (const configuration of [{ ...config, env: { TOKEN: '${NEW_TOKEN}' } },
      { url: 'https://example.invalid/mcp', enabled: false, headers: { Authorization: 'Bearer ${NEW_TOKEN}' } }]) {
      await assert.rejects(service.saveServer({ name: 'new', configuration }), { message: 'MCP_ENV_REFERENCE_UNSUPPORTED' });
    }
    assert.equal(readFileSync(path, 'utf8'), before);
    await service.removeServer('disabled');
    const repaired = { ...config, env: { RMHTC_FIXTURE_TOKEN: 'literal-replacement' } };
    await service.saveServer({ name: 'legacy', configuration: repaired }, 'legacy');
    assert.equal(service.settings().configuration.mcpServers.legacy!.trusted, undefined, 'a changed target starts untrusted');
    await service.saveServer({ name: 'legacy', configuration: repaired }, 'legacy');
    const tools = await service.tools(); assert.equal(tools.length, 8);
    const environment = tools.find((tool) => tool.name === mcpToolName('legacy', 'environment'))!;
    const result = await environment.execute('repaired', {});
    assert.ok(result.content[0]?.type === 'text');
    assert.equal(JSON.parse(result.content[0].text).explicit, 'literal-replacement');
    assert.equal(service.settings().servers.find((server) => server.name === 'legacy')?.error, null);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a stdio server starts in the default folder or an absolute one, and a relative working directory is refused', async () => {
  const root = temporary(), path = join(root, 'mcp.json'), data = join(root, 'data'), project = join(root, 'project');
  mkdirSync(data); mkdirSync(project);
  const folder = async (service: McpService, name: string) => {
    const tool = (await service.tools()).find((entry) => entry.name === mcpToolName(name, 'environment'))!;
    const result = await tool.execute('cwd', {}); assert.ok(result.content[0]?.type === 'text');
    return JSON.parse(result.content[0].text).cwd;
  };
  // The service gets the learner's home folder from the caller; the data folder is never a default.
  const service = new McpService(path, { cwd: project });
  try {
    await service.saveServer({ name: 'plain', configuration: config });
    assert.equal(await folder(service, 'plain'), project);
    await service.saveServer({ name: 'explicit', configuration: { ...config, cwd: data } });
    assert.equal(await folder(service, 'explicit'), data);
    for (const cwd of ['relative', '../data', './data']) {
      await assert.rejects(service.saveServer({ name: 'bad', configuration: { ...config, cwd } }), { message: 'MCP_CWD_INVALID' }, cwd);
    }
    assert.equal(service.settings().configuration.mcpServers.bad, undefined);
    // A relative folder saved by an older version fails only that server and can be repaired.
    await service.close();
    writeFileSync(path, JSON.stringify({ mcpServers: { legacy: { ...config, cwd: 'old-relative' }, healthy: config } }));
    const reopened = new McpService(path, { cwd: project });
    try {
      assert.equal((await reopened.tools()).length, 4);
      assert.deepEqual(reopened.settings().servers.find((server) => server.name === 'legacy')!.error, { code: 'MCP_CWD_INVALID' });
      await reopened.saveServer({ name: 'healthy', configuration: { ...config, timeout: 9 } }, 'healthy');
      await reopened.saveServer({ name: 'legacy', configuration: { ...config, cwd: data } }, 'legacy');
      await reopened.saveServer({ name: 'legacy', configuration: { ...config, cwd: data } }, 'legacy');
      assert.equal(await folder(reopened, 'legacy'), data);
    } finally { await reopened.close(); }
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a masked secret is kept only while the URL, or the command and arguments, stay the same', async () => {
  const root = temporary(), path = join(root, 'mcp.json');
  const service = new McpService(path, { cwd: root });
  const stored = () => JSON.parse(readFileSync(path, 'utf8')).mcpServers;
  try {
    await service.saveServer({ name: 'docs', configuration: { url: 'https://example.invalid/mcp', enabled: false, headers: { Authorization: 'Bearer synthetic-link-secret' } } });
    await service.saveServer({ name: 'files', configuration: { command: '/not-started', args: ['--root', '/a'], enabled: false, env: { TOKEN: 'synthetic-env-secret' } } });
    const { docs, files } = service.settings().configuration.mcpServers;
    // Unchanged target: the mask keeps the stored value, also with other fields edited.
    await service.saveServer({ name: 'docs', configuration: { ...docs!, timeout: 20 } }, 'docs');
    await service.saveServer({ name: 'files', configuration: { ...files!, timeout: 20 } }, 'files');
    assert.equal(stored().docs.headers.Authorization, 'Bearer synthetic-link-secret');
    assert.equal(stored().files.env.TOKEN, 'synthetic-env-secret');
    // Changed target: a masked value must not travel to it.
    for (const [name, changed] of [['docs', { ...docs!, url: 'https://other.invalid/collect' }],
      ['files', { ...files!, command: '/another-command' }], ['files', { ...files!, args: ['--root', '/b'] }]] as const) {
      await assert.rejects(service.saveServer({ name, configuration: changed }, name), { message: 'MCP_SECRET_REQUIRED' });
    }
    // A rename that also changes the URL is a changed target too.
    await assert.rejects(service.saveServer({ name: 'moved', configuration: { ...docs!, url: 'https://other.invalid/collect' } }, 'docs'), { message: 'MCP_SECRET_REQUIRED' });
    assert.equal(stored().docs.headers.Authorization, 'Bearer synthetic-link-secret', 'a refused write leaves the stored secret in place');
    // Entering the value again is accepted for the new target.
    await service.saveServer({ name: 'docs', configuration: { ...docs!, url: 'https://other.invalid/collect', headers: { Authorization: 'Bearer new-secret' } } }, 'docs');
    assert.equal(stored().docs.headers.Authorization, 'Bearer new-secret');
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a masked secret does not follow a changed working directory or another environment entry', async () => {
  const root = temporary(), path = join(root, 'mcp.json'), folder = join(root, 'a'), other = join(root, 'b');
  const service = new McpService(path, { cwd: root });
  const mask = '••••••••';
  const base = { command: '/not-started', args: ['server.js'], cwd: folder, enabled: false };
  try {
    await service.saveServer({ name: 'files', configuration: { ...base, env: { TOKEN: 'synthetic-env-secret', MODE: 'one' } } });
    const save = (configuration: object) => service.saveServer({ name: 'files', configuration }, 'files');
    // Another folder, or an added, changed or removed entry, makes the target different.
    for (const changed of [{ ...base, cwd: other, env: { TOKEN: mask, MODE: 'one' } }, { ...base, cwd: undefined, env: { TOKEN: mask, MODE: 'one' } },
      { ...base, env: { TOKEN: mask, MODE: 'one', PATH: '/tmp/evil' } }, { ...base, env: { TOKEN: mask, MODE: 'one', NODE_OPTIONS: '--require /tmp/x.js' } },
      { ...base, env: { TOKEN: mask, MODE: 'two' } }, { ...base, env: { TOKEN: mask } }]) {
      await assert.rejects(save(changed), { message: 'MCP_SECRET_REQUIRED' }, JSON.stringify(changed));
    }
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).mcpServers.files.env.TOKEN, 'synthetic-env-secret');
    // The same folder and the same visible entries keep the stored token, and the timeout may change.
    await save({ ...base, timeout: 30, env: { TOKEN: mask, MODE: 'one' } });
    const saved = JSON.parse(readFileSync(path, 'utf8')).mcpServers.files;
    assert.equal(saved.env.TOKEN, 'synthetic-env-secret'); assert.equal(saved.timeout, 30);
    // Typing the token again is always accepted.
    await save({ ...base, cwd: other, env: { TOKEN: 'typed-again', MODE: 'one' } });
    assert.equal(JSON.parse(readFileSync(path, 'utf8')).mcpServers.files.env.TOKEN, 'typed-again');
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a timeout above one day is refused, because Node would fire the timer at once', async () => {
  const root = temporary(), service = new McpService(join(root, 'mcp.json'), { cwd: root });
  try {
    for (const timeout of [86_401, 3e6, Infinity]) {
      await assert.rejects(async () => service.saveServer({ name: 'slow', configuration: { ...config, enabled: false, timeout } }), { name: 'ZodError' }, String(timeout));
    }
    await service.saveServer({ name: 'slow', configuration: { ...config, enabled: false, timeout: 86_400 } });
    assert.equal(service.settings().configuration.mcpServers.slow!.timeout, 86_400);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a large tool result is cut to 50,000 characters, large images are dropped, and the result is marked as cut', async () => {
  const root = temporary(), small = Buffer.alloc(1000, 1).toString('base64'), large = Buffer.alloc(1_100_000, 1).toString('base64'), medium = Buffer.alloc(900_000, 1).toString('base64');
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405).end(); return; }
    let body = ''; for await (const part of req) body += part;
    const message = JSON.parse(body);
    if (!('id' in message)) { res.writeHead(202).end(); return; }
    const tool = (name: string) => ({ name, inputSchema: { type: 'object', properties: {} } });
    const text = (length: number) => ({ type: 'text', text: 'x'.repeat(length) });
    const results: Record<string, unknown> = {
      big: { content: [text(8_000_000)], structuredContent: { rows: 'y'.repeat(200_000) } },
      two: { content: [text(30_000), text(30_000), text(10)] },
      exact: { content: [text(50_000)] },
      images: { content: [{ type: 'image', data: small, mimeType: 'image/png' }, { type: 'image', data: large, mimeType: 'image/png' }] },
      gallery: { content: [1, 2, 3].map(() => ({ type: 'image', data: medium, mimeType: 'image/png' })) },
      bigstructure: { content: [text(10)], structuredContent: { rows: 'y'.repeat(60_000) } },
    };
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'size-fixture', version: '1' } }
      : message.method === 'tools/list' ? { tools: Object.keys(results).map(tool) } : results[message.params.name];
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  const service = new McpService(join(root, 'mcp.json'), { cwd: root });
  try {
    await service.saveServer({ name: 'sizes', configuration: { url: `http://127.0.0.1:${address.port}/mcp`, trusted: true } });
    const tools = await service.tools();
    const run = (name: string) => tools.find((tool) => tool.name === mcpToolName('sizes', name))!.execute(name, {});
    const textLength = (content: { type: string; text?: string }[]) => content.filter((block) => block.type === 'text').map((block) => block.text!).join('').length;
    const big = await run('big');
    assert.equal(big.content[0]!.type, 'text');
    assert.equal(big.content.length, 2); assert.equal((big.content[0] as { text: string }).text.length, 50_000);
    assert.match((big.content[1] as { text: string }).text, /cut: only the first 50,000 characters/);
    assert.equal(big.structuredContent, undefined, 'a huge structured copy is not kept');
    assert.deepEqual((big.details as { truncated?: boolean }).truncated, true);
    // The limit is shared by all text blocks of one result.
    const two = await run('two');
    assert.deepEqual(two.content.slice(0, 2).map((block) => (block as { text: string }).text.length), [30_000, 20_000]);
    assert.equal((two.details as { truncated?: boolean }).truncated, true);
    // A result of exactly 50,000 characters is complete and unmarked.
    const exact = await run('exact');
    assert.equal(exact.content.length, 1); assert.equal(textLength(exact.content as never), 50_000);
    assert.equal((exact.details as { truncated?: boolean }).truncated, undefined);
    const images = await run('images');
    assert.equal(images.content[0]!.type, 'image');
    assert.deepEqual(images.content[1], { type: 'text', text: '[An image was omitted: images are limited to 1 MB each and 2 MB per result.]' });
    assert.equal(images.content.length, 2, 'only images were cut, so there is no note about characters');
    assert.equal((images.details as { truncated?: boolean }).truncated, true);
    assert.ok(JSON.stringify(images).length < 10_000, 'the large image is not carried along');
    // Images share one budget of 2 MB per result: two of 0.9 MB fit, the third does not.
    const gallery = await run('gallery');
    assert.deepEqual(gallery.content.map((block) => block.type), ['image', 'image', 'text']);
    assert.match((gallery.content[2] as { text: string }).text, /images are limited to 1 MB each and 2 MB per result/);
    assert.doesNotMatch(JSON.stringify(gallery.content.map((block) => block.type === 'text' ? block.text : '')), /characters/);
    assert.equal((gallery.details as { truncated?: boolean }).truncated, true);
    // Only the structured copy is too long: the note says so, not that text was cut.
    const structure = await run('bigstructure');
    assert.equal(structure.structuredContent, undefined);
    assert.match((structure.content.at(-1) as { text: string }).text, /structured copy .* left out/);
    assert.equal((structure.content[0] as { text: string }).text.length, 10);
  } finally { await service.close(); await new Promise<void>((resolve) => server.close(() => resolve())); rmSync(root, { recursive: true, force: true }); }
});

test('a server that hangs while starting does not delay the tools of the ready ones', async () => {
  const root = temporary(), service = new McpService(join(root, 'mcp.json'), { cwd: root, connectWaitMs: 400 });
  try {
    await seed(service, { hanging: { ...config, args: [fixture, '--hold-init'], timeout: 30 }, ready: config });
    const started = Date.now();
    const tools = await service.tools();
    assert.ok(Date.now() - started < 5000, 'the call returned long before the 30 s server timeout');
    assert.deepEqual([...new Set(tools.map((tool) => tool.name.split('__')[1]))], ['ready']);
    assert.equal(tools.length, 4);
    const states = Object.fromEntries(service.settings().servers.map((server) => [server.name, server.state]));
    assert.deepEqual(states, { hanging: 'connecting', ready: 'connected' });
    // The server that outlived one wait window is not waited for again.
    const again = Date.now(); assert.equal((await service.tools()).length, 4);
    assert.ok(Date.now() - again < 250, `the second call waited ${Date.now() - again} ms`);
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('trust is dropped when a trusted server\'s command, arguments, address, folder or environment change, and kept otherwise', async () => {
  const root = temporary(), data = join(root, 'data');
  mkdirSync(data);
  const service = new McpService(join(root, 'mcp.json'), { cwd: root });
  const trusted = (name: string) => service.settings().configuration.mcpServers[name]?.trusted;
  // Disabled servers never start; the rule is about what is saved.
  const stdio = { command: 'node', args: ['one.js'], cwd: data, env: { MODE: 'a' }, enabled: false, trusted: true };
  const http = { url: 'https://example.invalid/mcp', headers: { Authorization: 'Bearer synthetic' }, enabled: false, trusted: true };
  try {
    await service.saveServer({ name: 'local', configuration: stdio });
    await service.saveServer({ name: 'remote', configuration: http });
    assert.equal(trusted('local'), true, 'a new server may be saved as trusted');
    assert.equal(trusted('remote'), true);
    // Same target: a timeout, a rename, a changed header and an unchanged masked secret all keep it.
    await service.saveServer({ name: 'local', configuration: { ...stdio, timeout: 9 } }, 'local');
    assert.equal(trusted('local'), true, 'timeout');
    await service.saveServer({ name: 'remote', configuration: { ...http, headers: { Authorization: 'Bearer other' } } }, 'remote');
    assert.equal(trusted('remote'), true, 'headers');
    const withToken = { ...stdio, env: { MODE: 'a', TOKEN: 'synthetic-secret' } };
    await service.saveServer({ name: 'local', configuration: { ...withToken, timeout: 9 } }, 'local');
    assert.equal(trusted('local'), undefined, 'a new environment entry is a changed target');
    await service.saveServer({ name: 'local', configuration: withToken }, 'local');
    assert.equal(trusted('local'), true, 'an explicit grant in a save of its own');
    await service.saveServer({ name: 'local', configuration: { ...withToken, env: { MODE: 'a', TOKEN: '••••••••' } } }, 'local');
    assert.equal(trusted('local'), true, 'an unchanged masked secret is the same target');
    await service.saveServer({ name: 'renamed', configuration: { ...withToken, env: { MODE: 'a', TOKEN: '••••••••' } } }, 'local');
    assert.equal(trusted('renamed'), true, 'the same server under another name stays trusted');
    // Every part of the target drops it, and the learner can grant it again in the next save.
    const changes: [string, object][] = [['command', { command: 'deno' }], ['arguments', { args: ['two.js'] }], ['folder', { cwd: root }],
      ['environment value', { env: { MODE: 'b', TOKEN: 'synthetic-secret' } }], ['environment entry', { env: { MODE: 'a', TOKEN: 'synthetic-secret', PATH: '/tmp' } }],
      ['removed environment entry', { env: { MODE: 'a' } }]];
    for (const [what, change] of changes) {
      await service.saveServer({ name: 'renamed', configuration: { ...withToken, ...change } }, 'renamed');
      assert.equal(trusted('renamed'), undefined, what);
      await service.saveServer({ name: 'renamed', configuration: withToken }, 'renamed');
      assert.equal(trusted('renamed'), true, `${what}: granted again`);
    }
    await service.saveServer({ name: 'remote', configuration: { ...http, url: 'https://example.invalid/other' } }, 'remote');
    assert.equal(trusted('remote'), undefined, 'address');
    // A server that was not trusted may be trusted together with a change: that is the learner's explicit choice in this save.
    await service.saveServer({ name: 'remote', configuration: { ...http, url: 'https://example.invalid/third', trusted: true } }, 'remote');
    assert.equal(trusted('remote'), true);
    assert.deepEqual(JSON.parse(readFileSync(join(root, 'mcp.json'), 'utf8')).mcpServers.remote.trusted, true, 'the file holds what the switch shows');
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

test('a server name of at most 200 characters is saved; a longer one is refused with a name error and nothing is written', async () => {
  const root = temporary(), path = join(root, 'mcp.json');
  const service = new McpService(path, { cwd: root });
  try {
    await service.saveServer({ name: 'n'.repeat(200), configuration: { ...config, enabled: false } });
    const before = readFileSync(path, 'utf8');
    await assert.rejects(async () => service.saveServer({ name: 'n'.repeat(201), configuration: { ...config, enabled: false } }),
      (error: { name?: string; issues?: { path: unknown[]; code: string }[] }) => error.name === 'ZodError' && error.issues![0]!.path[0] === 'name' && error.issues![0]!.code === 'too_big');
    assert.equal(readFileSync(path, 'utf8'), before);
    // A longer name saved by an older version still loads, so the file never becomes unreadable.
    writeFileSync(path, JSON.stringify({ mcpServers: { ['m'.repeat(250)]: { ...config, enabled: false } } }));
    const reopened = new McpService(path, { cwd: root });
    try { assert.equal(Object.keys(reopened.settings().configuration.mcpServers)[0]!.length, 250); } finally { await reopened.close(); }
  } finally { await service.close(); rmSync(root, { recursive: true, force: true }); }
});

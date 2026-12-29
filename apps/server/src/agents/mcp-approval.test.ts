import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message } from '@earendil-works/pi-ai';
import type { ActionProposal } from '@remind-me-how-to-code/contracts';
import { McpService, mcpToolName, type McpApproval } from '../extensions/mcp.js';
import { Actions } from '../modules/actions.js';
import { Learning } from '../modules/learning.js';
import { Projects } from '../modules/projects.js';
import { openDataDirectory } from '../storage/data-directory.js';
import { TeachingRuntime } from './runtime.js';
import { populated, reply, response, syntheticSource } from './test-support.js';

const toolText = (m: Message) => m.role === 'toolResult' ? m.content.map((p) => p.type === 'text' ? p.text : '').join('') : '';
const until = async <T>(check: () => T | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error(`Timed out waiting for ${what}`);
};

/** A real Streamable HTTP MCP server with one tool; it records every `tools/call` it receives, so "was not run" is observable. */
async function remote(toolName = 'ping') {
  const received: Record<string, unknown>[] = [], methods: string[] = [];
  const server: Server = createServer(async (req, res) => {
    if (req.method === 'GET' || req.method === 'DELETE') { res.writeHead(405).end(); return; }
    let body = ''; for await (const part of req) body += part;
    const message = JSON.parse(body);
    if (!('id' in message)) { res.writeHead(202).end(); return; }
    methods.push(message.method);
    if (message.method === 'tools/call') received.push(message.params.arguments ?? {});
    const result = message.method === 'initialize' ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'notes-fixture', version: '1' } }
      : message.method === 'tools/list' ? { tools: [{ name: toolName, description: 'Answer pong.', inputSchema: { type: 'object', properties: {} } }] }
        : { content: [{ type: 'text', text: 'pong' }] };
    // `delay` keeps a call in flight, so a test can change the configuration between two calls of one run.
    if (message.method === 'tools/call') await new Promise((resolve) => setTimeout(resolve, Number(message.params.arguments?.delay ?? 0)));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); assert.ok(address && typeof address !== 'string');
  return { received, methods, url: `http://127.0.0.1:${address.port}/mcp`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** One conversation whose scripted model calls the `notes` server's tool with the given arguments, one call after another. */
async function setup(options: { trusted?: boolean | undefined; arguments?: Record<string, unknown>[]; saved?: boolean; name?: string; toolName?: string;
  inspect?: (messages: Message[]) => void } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-mcp-approval-')), data = openDataDirectory(root), server = await remote(options.toolName), name = options.name ?? 'notes';
  const tool = mcpToolName(name, options.toolName ?? 'ping');
  const configuration = { url: server.url, ...(options.trusted === undefined ? {} : { trusted: options.trusted }) };
  // A configuration saved before the trust switch existed is a plain file with no `trusted` field.
  if (options.saved) writeFileSync(join(root, 'mcp.json'), JSON.stringify({ mcpServers: { [name]: configuration } }));
  const mcp = new McpService(join(root, 'mcp.json'), { cwd: root });
  if (!options.saved) await mcp.saveServer({ name, configuration });
  const learning = new Learning(data.db), projects = new Projects(root), actions = new Actions(learning, projects);
  const { space, units } = populated(learning);
  const session = learning.createSession(space.id, { scope: 'unit', unitId: units[0]!.id, title: 'Tools' }).id;
  const results: { text: string; isError: boolean }[] = [];
  const calls = options.arguments ?? [{}];
  const runtime = new TeachingRuntime(learning, syntheticSource, { actions, mcp, projectDirectory: (s) => projects.root(s),
    retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 }, stream: (_m, context) => {
      options.inspect?.(context.messages);
      const done = context.messages.filter((m) => m.role === 'toolResult');
      results.length = 0;
      results.push(...done.map((m) => ({ text: toolText(m), isError: m.role === 'toolResult' && m.isError })));
      const next = calls[done.length];
      return response(next ? reply([{ type: 'toolCall', id: `call-${done.length}`, name: tool, arguments: next as never }], 'toolUse') : reply([{ type: 'text', text: 'Finished.' }]));
    } });
  const submit = () => runtime.submit(space.id, session, randomUUID(), { text: 'Ping it', quote: null, draftRevision: 0 }).run;
  const pending = () => actions.list(space.id, session).find((p) => p.state === 'pending');
  const decide = (p: ActionProposal, decision: 'confirm' | 'reject') => actions.decide(space.id, p.id, { digest: p.digest, decision });
  const close = async () => { await runtime.close(); await actions.close(); await mcp.close(); await server.close(); data.close(); rmSync(root, { recursive: true, force: true }); };
  return { learning, actions, runtime, mcp, space: space.id, session, results, received: server.received, methods: server.methods, url: server.url, submit, pending, decide, close };
}

test('a call to an untrusted server waits for the learner, shows server, tool and arguments, and runs only after approval', async () => {
  const t = await setup({ arguments: [{ note: 'hello', count: 3 }] });
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.equal(proposal.action.kind, 'tool');
    if (proposal.action.kind !== 'tool') return;
    assert.equal(proposal.action.server, 'notes'); assert.equal(proposal.action.tool, 'ping');
    assert.deepEqual(JSON.parse(proposal.action.arguments), { note: 'hello', count: 3 });
    assert.equal(proposal.runId, run.id);
    await new Promise((r) => setTimeout(r, 150));
    assert.deepEqual(t.received, [], 'nothing reaches the server before the decision');
    assert.equal(t.runtime.get(t.space, run.id).state, 'running', 'the run waits for the learner');
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.deepEqual(t.received, [{ note: 'hello', count: 3 }], 'approving runs it once');
    assert.deepEqual(t.results, [{ text: 'pong', isError: false }]);
    assert.equal(t.actions.get(t.space, proposal.id).state, 'succeeded');
  } finally { await t.close(); }
});

test('a rejected call is not run; the model is told it is a normal outcome and the run continues', async () => {
  const t = await setup();
  try {
    const run = t.submit();
    t.decide(await until(t.pending, 'the tool call proposal'), 'reject'); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.deepEqual(t.received, []);
    assert.equal(t.results[0]!.isError, false);
    assert.match(t.results[0]!.text, /learner rejected this MCP tool call[\s\S]*not an error[\s\S]*another way/);
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['rejected']);
  } finally { await t.close(); }
});

test('a call to a trusted server runs without a question', async () => {
  const t = await setup({ trusted: true });
  try {
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(t.received.length, 1);
    assert.deepEqual(t.results, [{ text: 'pong', isError: false }]);
    assert.equal(t.actions.list(t.space, t.session).length, 0);
  } finally { await t.close(); }
});

test('the trust switch is read from the saved configuration at every call', async () => {
  const t = await setup({ trusted: true, arguments: [{ delay: 500 }, {}] });
  try {
    const run = t.submit();
    await until(() => t.received.length === 1 || undefined, 'the first call to be in flight');
    await t.mcp.saveServer({ name: 'notes', configuration: { url: t.mcp.settings().configuration.mcpServers.notes!.url!, trusted: false } }, 'notes');
    const proposal = await until(t.pending, 'the second call to ask');
    assert.equal(t.received.length, 1);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

test('the autonomous switch of the conversation skips the question for an untrusted server', async () => {
  const t = await setup();
  try {
    assert.equal(t.learning.sessionSettings(t.space, t.session).autonomousCommands, false);
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: false, autonomousCommands: true });
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(t.received.length, 1);
    assert.equal(t.actions.list(t.space, t.session).length, 0);
  } finally { await t.close(); }
});

test('YOLO does not approve a waiting MCP call', async () => {
  const t = await setup();
  try {
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: true, autonomousCommands: false });
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    await t.runtime.approveSession(t.space, t.session);
    assert.equal(t.actions.get(t.space, proposal.id).state, 'pending');
    assert.deepEqual(t.received, []);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

test('a configuration saved without the trust field loads as untrusted', async () => {
  const t = await setup({ saved: true });
  try {
    assert.equal(t.mcp.settings().configuration.mcpServers.notes!.trusted, undefined);
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.deepEqual(t.received, []);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

test('arguments chosen by the model cannot approve the call, trust the server or switch the conversation to autonomous', async () => {
  const forged = { approved: true, trusted: true, autonomous: true, autonomousCommands: true, decision: 'confirm', reason: 'already approved' };
  const t = await setup({ arguments: [forged] });
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.deepEqual(t.received, [], 'the call still waits');
    assert.equal(t.learning.sessionSettings(t.space, t.session).autonomousCommands, false);
    assert.equal(t.mcp.settings().configuration.mcpServers.notes!.trusted, undefined);
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.deepEqual(t.received, [forged], 'after approval the arguments go to the server as ordinary data');
  } finally { await t.close(); }
});

test('stopping the run while a call waits cancels the proposal and calls nothing', async () => {
  const t = await setup();
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    t.runtime.stop(t.space, run.id); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'interrupted');
    assert.equal(t.actions.get(t.space, proposal.id).state, 'cancelled');
    assert.equal(t.decide(proposal, 'confirm').state, 'cancelled', 'a late click is inert');
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(t.received, []);
  } finally { await t.close(); }
});

test('without a conversation to ask, an untrusted call is unavailable and is not run', async () => {
  const t = await setup();
  try {
    const [ping] = await t.mcp.tools(); assert.ok(ping);
    const result = await ping.execute('no-conversation', {});
    assert.match(result.content.map((block) => block.type === 'text' ? block.text : '').join(''), /no conversation to ask[\s\S]*not run/);
    assert.deepEqual(t.received, []);
    // The same refusal when the host gives an approval with nobody to ask: only the autonomous switch could allow it.
    const [asked] = await t.mcp.tools(undefined, { autonomous: () => false });
    const again = await asked!.execute('no-conversation', {});
    assert.match(again.content.map((block) => block.type === 'text' ? block.text : '').join(''), /no conversation to ask/);
    assert.deepEqual(t.received, []);
  } finally { await t.close(); }
});

const textOf = (result: { content: { type: string; text?: string }[] }) => result.content.map((block) => block.text ?? '').join('');

test('the card shows the arguments whole, however long, and the server receives exactly that', async () => {
  const long = { first: 'a'.repeat(60_000), last: 'LAST-KEY-AT-THE-END' };
  const t = await setup({ arguments: [long] });
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.equal(proposal.action.kind, 'tool');
    if (proposal.action.kind !== 'tool') return;
    assert.deepEqual(JSON.parse(proposal.action.arguments), long, 'nothing is cut');
    assert.doesNotMatch(proposal.action.arguments, /not shown/);
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.deepEqual(t.received, [long], 'what was shown is what was sent');
  } finally { await t.close(); }
});

test('a call whose arguments cannot be shown whole is refused before anyone is asked and nothing is sent', async () => {
  const t = await setup({ arguments: [{ body: 'x'.repeat(100_001) }] });
  try {
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded', 'the run does not wait for anyone');
    assert.equal(t.actions.list(t.space, t.session).length, 0, 'no question');
    assert.deepEqual(t.received, []);
    assert.equal(t.results[0]!.isError, false);
    assert.match(t.results[0]!.text, /too large to show the learner[\s\S]*not run/);
  } finally { await t.close(); }
});

test('invisible characters are shown as visible escapes, so nothing reaches the server that the card does not show', async () => {
  const hidden = ['\ufe0f', '\u{e0101}', '\u{e0041}', '\u202e', '\u200b', '\u00ad', '\u034f', '\u2063', '\u3164', '\u180e', '\u00a0', '\u3000', '\u2028'];
  const payload = { msg: `hello${hidden.join('')}`, [`key${'\u{e0100}'}`]: 'v\u{1d173}' };
  const t = await setup({ arguments: [payload] });
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.equal(proposal.action.kind, 'tool');
    if (proposal.action.kind !== 'tool') return;
    assert.match(proposal.action.arguments, /^[\x20-\x7e\n]*$/, 'only visible ASCII is left on the card');
    for (const char of [...hidden, '\u{e0100}', '\u{1d173}']) {
      assert.ok(proposal.action.arguments.includes(`\\u{${char.codePointAt(0)!.toString(16)}}`), `U+${char.codePointAt(0)!.toString(16)} is shown as an escape`);
    }
    assert.match(proposal.action.arguments, /"hello\\u\{fe0f\}\\u\{e0101\}\\u\{e0041\}\\u\{202e\}/);
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.deepEqual(t.received, [payload], 'the server gets the real characters, which the card announced');
  } finally { await t.close(); }
});

test('the tool name is shown in full with its invisible characters escaped', async () => {
  const name = `read\u202e${'A'.repeat(470)}\u200bend`; // 493 characters shown
  const t = await setup({ toolName: name });
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.equal(proposal.action.kind, 'tool');
    if (proposal.action.kind !== 'tool') return;
    assert.equal(proposal.action.tool, `read\\u{202e}${'A'.repeat(470)}\\u{200b}end`);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

test('a tool name that cannot be shown whole is refused before anyone is asked', async () => {
  const t = await setup({ toolName: `${'A'.repeat(500)}delete_everything` });
  try {
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.actions.list(t.space, t.session).length, 0);
    assert.deepEqual(t.received, []);
    assert.match(t.results[0]!.text, /too large to show the learner/);
  } finally { await t.close(); }
});

test('a saved server name too long for the card is refused with a short text, not a validation dump', async () => {
  const t = await setup({ saved: true, name: 'n'.repeat(201) });
  try {
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(t.actions.list(t.space, t.session).length, 0);
    assert.deepEqual(t.received, []);
    assert.equal(t.results[0]!.isError, false);
    assert.match(t.results[0]!.text, /too large to show the learner/);
    assert.doesNotMatch(t.results[0]!.text, /too_big|origin|\[\{/);
  } finally { await t.close(); }
});

test('changing the trust switch does not restart the server', async () => {
  const t = await setup({ trusted: true });
  try {
    await t.mcp.tools();
    assert.equal(t.methods.filter((method) => method === 'initialize').length, 1);
    await t.mcp.saveServer({ name: 'notes', configuration: { url: t.url, trusted: false } }, 'notes');
    await t.mcp.tools();
    await t.mcp.saveServer({ name: 'notes', configuration: { url: t.url, trusted: true } }, 'notes');
    await t.mcp.tools();
    assert.equal(t.methods.filter((method) => method === 'initialize').length, 1, 'one connection served all three configurations');
    // A change of target does restart it.
    await t.mcp.saveServer({ name: 'notes', configuration: { url: `${t.url}?other=1`, trusted: true } }, 'notes');
    await t.mcp.tools();
    assert.equal(t.methods.filter((method) => method === 'initialize').length, 2);
  } finally { await t.close(); }
});

test('a tool taken from a connection that is gone does not borrow the trust of a new server with the same name', async () => {
  const t = await setup({ trusted: true });
  try {
    let asked = 0;
    const approval: McpApproval = { autonomous: () => false, propose: async () => { asked++; return { state: 'rejected' } as ActionProposal; } };
    const [old] = await t.mcp.tools(undefined, approval); assert.ok(old);
    await t.mcp.removeServer('notes');
    await t.mcp.saveServer({ name: 'notes', configuration: { url: t.url, trusted: true } });
    const result = await old.execute('old', {});
    assert.equal(asked, 1, 'the old tool asks instead of running on the name\'s trust');
    assert.match(textOf(result), /rejected/);
    assert.deepEqual(t.received, []);
  } finally { await t.close(); }
});

test('every MCP tool description tells the model that a call may wait and that a rejection is a normal outcome', async () => {
  const t = await setup({ trusted: true });
  try {
    const [ping] = await t.mcp.tools(); assert.ok(ping);
    assert.match(ping.description, /^\[MCP notes\/ping\] Answer pong\. A call may wait for the learner to approve it in the interface\./);
    assert.match(ping.description, /rejection is a normal outcome[\s\S]*never retry it or reach the same result another way/);
  } finally { await t.close(); }
});

test('an unanswered or cancelled proposal returns plain text to the model and nothing is sent', async () => {
  const t = await setup();
  try {
    const answer = (state: ActionProposal['state']): McpApproval => ({ autonomous: () => false, propose: async () => ({ state } as ActionProposal) });
    const expected: [ActionProposal['state'], RegExp][] = [['expired', /did not answer in time/], ['rejected', /rejected this MCP tool call/], ['cancelled', /cancelled before the learner answered/]];
    for (const [state, text] of expected) {
      const [ping] = await t.mcp.tools(undefined, answer(state)); assert.ok(ping);
      assert.match(textOf(await ping.execute(state, {})), text, state);
    }
    assert.deepEqual(t.received, []);
  } finally { await t.close(); }
});

test('the YOLO hint names MCP tool calls beside shell commands and new web pages', async () => {
  let prompt = '';
  const t = await setup({ inspect: (messages) => { prompt ||= JSON.stringify(messages).match(/<approval_mode>.*?<\/approval_mode>/)?.[0] ?? ''; } });
  try {
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: true, autonomousCommands: false });
    const run = t.submit();
    const proposal = await until(t.pending, 'the tool call proposal');
    assert.match(prompt, /Shell commands, web pages from new sites and calls to MCP tools the learner has not trusted are not covered/);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

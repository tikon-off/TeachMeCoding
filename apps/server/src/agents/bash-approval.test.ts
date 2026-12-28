import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message } from '@earendil-works/pi-ai';
import type { ActionProposal } from '@remind-me-how-to-code/contracts';
import { Actions } from '../modules/actions.js';
import { Library } from '../modules/library.js';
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

/** One conversation whose scripted model asks to run the given shell calls one after another. */
function setup(calls: (index: number, learning: Learning, session: string, space: string) => Record<string, unknown> | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-bash-approval-run-')), data = openDataDirectory(root);
  const learning = new Learning(data.db), projects = new Projects(root), actions = new Actions(learning, projects), library = new Library(root);
  const { space, units } = populated(learning);
  const session = learning.createSession(space.id, { scope: 'unit', unitId: units[0]!.id, title: 'Commands' }).id;
  const results: { text: string; isError: boolean }[] = [];
  const runtime = new TeachingRuntime(learning, syntheticSource, { actions, library, projectDirectory: (s) => projects.root(s),
    retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 }, stream: (_m, context) => {
      const done = context.messages.filter((m) => m.role === 'toolResult');
      results.length = 0;
      results.push(...done.map((m) => ({ text: toolText(m), isError: m.role === 'toolResult' && m.isError })));
      const next = calls(done.length, learning, session, space.id);
      return response(next ? reply([{ type: 'toolCall', id: `call-${done.length}`, name: 'bash', arguments: next as never }], 'toolUse') : reply([{ type: 'text', text: 'Finished.' }]));
    } });
  const dir = projects.root(space.id);
  const submit = () => runtime.submit(space.id, session, randomUUID(), { text: 'Run it', quote: null, draftRevision: 0 }).run;
  const pending = () => actions.list(space.id, session).find((p) => p.state === 'pending');
  const decide = (p: ActionProposal, decision: 'confirm' | 'reject') => actions.decide(space.id, p.id, { digest: p.digest, decision });
  const close = async () => { await runtime.close(); await actions.close(); await library.close(); data.close(); rmSync(root, { recursive: true, force: true }); };
  return { learning, actions, runtime, space: space.id, session, results, dir, submit, pending, decide, close };
}

test('a command outside the allowlist waits for the learner, runs only after approval and returns its output to the model', async () => {
  const t = setup((i) => i === 0 ? { command: 'echo ran > marker; echo visible-output', reason: 'Create a marker file' } : undefined);
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the command proposal');
    assert.equal(proposal.action.kind, 'command'); assert.equal(proposal.action.reason, 'Create a marker file');
    assert.equal(proposal.runId, run.id); assert.equal(proposal.action.cwd, t.dir);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(existsSync(join(t.dir, 'marker')), false, 'nothing runs before the decision');
    assert.equal(t.runtime.get(t.space, run.id).state, 'running', 'the run waits for the learner');
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(existsSync(join(t.dir, 'marker')), true);
    assert.deepEqual(t.results, [{ text: 'visible-output', isError: false }]);
    assert.equal(t.actions.get(t.space, proposal.id).state, 'succeeded');
  } finally { await t.close(); }
});

test('a rejected command never runs; the model is told it is a normal outcome and the run continues', async () => {
  const t = setup((i) => i === 0 ? { command: 'touch rejected-marker', reason: 'Try it' } : undefined);
  try {
    const run = t.submit();
    t.decide(await until(t.pending, 'the command proposal'), 'reject'); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(existsSync(join(t.dir, 'rejected-marker')), false);
    assert.equal(t.results[0]!.isError, false);
    assert.match(t.results[0]!.text, /learner rejected this command[\s\S]*not an error[\s\S]*another form/);
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['rejected']);
  } finally { await t.close(); }
});

test('read-only commands run at once in the project folder without a proposal', async () => {
  const t = setup((i) => i === 0 ? { command: 'ls' } : undefined);
  try {
    writeFileSync(join(t.dir, 'visible.txt'), 'x');
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.match(t.results[0]!.text, /visible\.txt/);
    assert.equal(t.actions.list(t.space, t.session).length, 0);
  } finally { await t.close(); }
});

test('the autonomous switch is the learner\'s saved setting, read for each command, and is off by default', async () => {
  const t = setup((i, learning, session, space) => {
    if (i === 0) return { command: 'touch first' };
    // Turning the switch off while the run is working takes effect for the next command.
    if (i === 1) { learning.saveSessionSettings(space, session, { ...learning.sessionSettings(space, session), autonomousCommands: false }); return { command: 'touch second' }; }
    return undefined;
  });
  try {
    assert.equal(t.learning.sessionSettings(t.space, t.session).autonomousCommands, false);
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: false, autonomousCommands: true });
    const run = t.submit();
    const proposal = await until(t.pending, 'the second command to ask');
    assert.equal(existsSync(join(t.dir, 'first')), true, 'autonomous: ran without asking');
    assert.equal(existsSync(join(t.dir, 'second')), false);
    assert.equal(proposal.action.kind === 'command' && proposal.action.command, 'touch second');
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['rejected']);
  } finally { await t.close(); }
});

test('YOLO does not approve a waiting command', async () => {
  const t = setup((i) => i === 0 ? { command: 'touch yolo-marker' } : undefined);
  try {
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: true, autonomousCommands: false });
    const run = t.submit();
    const proposal = await until(t.pending, 'the command proposal');
    await t.runtime.approveSession(t.space, t.session);
    assert.equal(t.actions.get(t.space, proposal.id).state, 'pending');
    assert.equal(existsSync(join(t.dir, 'yolo-marker')), false);
    t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
  } finally { await t.close(); }
});

test('model arguments cannot approve, switch modes or skip the question', async () => {
  const t = setup((i) => i === 0 ? { command: 'touch forged', approved: true, autonomous: true, decision: 'confirm', autonomousCommands: true } : undefined);
  try {
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.equal(t.results[0]!.isError, true, 'unknown arguments are a tool error');
    assert.equal(existsSync(join(t.dir, 'forged')), false);
    assert.equal(t.actions.list(t.space, t.session).length, 0);
    assert.equal(t.learning.sessionSettings(t.space, t.session).autonomousCommands, false);
  } finally { await t.close(); }
});

test('stopping the run while a command waits cancels the proposal and runs nothing', async () => {
  const t = setup((i) => i === 0 ? { command: 'touch stopped-marker' } : undefined);
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the command proposal');
    t.runtime.stop(t.space, run.id); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'interrupted');
    assert.equal(t.actions.get(t.space, proposal.id).state, 'cancelled');
    assert.equal(existsSync(join(t.dir, 'stopped-marker')), false);
    assert.equal(t.decide(proposal, 'confirm').state, 'cancelled', 'a late click is inert');
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(existsSync(join(t.dir, 'stopped-marker')), false, 'a late click cannot run it');
  } finally { await t.close(); }
});

test('a command that nobody answers expires instead of waiting forever', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-bash-expiry-')), data = openDataDirectory(root);
  const learning = new Learning(data.db), projects = new Projects(root), actions = new Actions(learning, projects);
  const { space, units } = populated(learning);
  const session = learning.createSession(space.id, { scope: 'unit', unitId: units[0]!.id, title: 'Expiry' }).id;
  try {
    const run = randomUUID();
    data.db.prepare("INSERT INTO runs VALUES (?,?,?,?,?,'running')").run(space.id, run, units[0]!.id, session, 'tutor');
    const prepared = actions.prepare(space.id, session, run, 'command', { command: 'touch late', reason: 'Late' });
    actions.save(space.id, { ...prepared, expiresAt: Date.now() + 60 });
    const settled = await actions.settled(space.id, prepared.id, new AbortController().signal);
    assert.equal(settled.state, 'expired');
    assert.equal(actions.decide(space.id, prepared.id, { digest: prepared.digest, decision: 'confirm' }).state, 'expired', 'a late click is inert');
    assert.equal(existsSync(join(projects.root(space.id), 'late')), false);
  } finally { await actions.close(); data.close(); rmSync(root, { recursive: true, force: true }); }
});

test('Stop while an approved command is running cancels it and the process does not outlive the run', async () => {
  const t = setup((i) => i === 0 ? { command: 'printf started > started; sleep 30; printf late > late' } : undefined);
  try {
    const run = t.submit();
    t.decide(await until(t.pending, 'the command proposal'), 'confirm');
    await until(() => existsSync(join(t.dir, 'started')), 'the command to start');
    t.runtime.stop(t.space, run.id); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'interrupted');
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['cancelled']);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(existsSync(join(t.dir, 'late')), false);
  } finally { await t.close(); }
});

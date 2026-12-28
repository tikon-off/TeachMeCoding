import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAgentEvent, type AgentDisplayPart, type AgentEventData } from '@remind-me-how-to-code/contracts';
import { Learning } from '../modules/learning.js';
import { openDatabase } from './database.js';
import { coalesceDelta, compactFinishedRuns, compactRunEvents, runFamilies } from './run-events.js';
import { seedRun, seedTask, streamedReply } from './test-support.js';

const project = (run: string, events: { seq: number; data: AgentEventData }[]) =>
  events.reduce<AgentDisplayPart[]>((parts, { seq, data }) => applyAgentEvent(parts, { runId: run, seq, data }), []);
const stored = (db: ReturnType<typeof openDatabase>, table: string, run: string) =>
  (db.prepare(`SELECT seq,value FROM ${table} WHERE run_id=? ORDER BY seq`).all(run) as { seq: number; value: string }[]).map((r) => ({ seq: r.seq, data: JSON.parse(r.value) as AgentEventData }));

test('merging fragments of one part never changes what the events display', () => {
  // Deterministic mulberry32 (a good generator: low bits of a plain LCG cycle and never produced adjacent fragments).
  let state = 7;
  const next = (n: number) => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
  // The property is only meaningful if the walk really puts fragments of different parts next to each other.
  const adjacent = { toolOtherCall: 0, reasoningOtherPart: 0, toolSameCall: 0, reasoningSamePart: 0 };
  for (let round = 0; round < 300; round++) {
    const events: AgentEventData[] = [];
    for (let i = 0, length = 5 + next(60); i < length; i++) {
      const part = next(3), kind = next(8);
      events.push(kind < 3 ? { type: 'text', delta: `t${i}`, partId: `p${part}` }
        : kind === 3 ? { type: 'text', delta: `legacy${i}` }
        : kind === 4 ? { type: 'reasoning', partId: `r${part}`, phase: next(4) === 0 ? 'start' : next(4) === 0 ? 'end' : 'delta', delta: `d${i}` }
        : kind === 5 ? { type: 'reasoning', partId: `r${part}`, phase: 'delta' }
        : kind === 6 ? { type: 'tool', name: 'read', callId: `c${part}`, phase: 'input', ...(next(2) ? { inputDelta: `{${i}` } : {}) }
        : { type: 'tool', name: 'read', callId: `c${part}`, phase: (['ready', 'start', 'end'] as const)[next(3)]!, input: { i } });
    }
    events.slice(1).forEach((b, i) => {
      const a = events[i]!;
      if (a.type === 'tool' && b.type === 'tool' && a.phase === 'input' && b.phase === 'input') adjacent[a.callId === b.callId ? 'toolSameCall' : 'toolOtherCall']++;
      if (a.type === 'reasoning' && b.type === 'reasoning' && a.phase === 'delta' && b.phase === 'delta') adjacent[a.partId === b.partId ? 'reasoningSamePart' : 'reasoningOtherPart']++;
    });
    const original = events.map((data, index) => ({ seq: index + 1, data }));
    // Merge exactly like the store does, keeping the last fragment's seq.
    const merged: typeof original = [];
    for (const item of original) {
      const last = merged.at(-1), combined = last ? coalesceDelta(last.data, item.data) : null;
      if (last && combined) merged[merged.length - 1] = { seq: item.seq, data: combined }; else merged.push(item);
    }
    assert.deepEqual(project('run', merged), project('run', original), `round ${round}`);
  }
  for (const [kind, count] of Object.entries(adjacent)) assert.ok(count > 20, `${kind}: ${count} adjacent pairs`);
});

test('adjacent fragments of different tool calls or reasoning parts are never merged', () => {
  const call = (callId: string, inputDelta: string): AgentEventData => ({ type: 'tool', name: 'read', callId, phase: 'input', inputDelta });
  assert.equal(coalesceDelta(call('a', '{'), call('b', '{')), null);
  assert.deepEqual(coalesceDelta(call('a', '{'), call('a', '}')), call('a', '{}'));
  assert.equal(coalesceDelta({ type: 'tool', name: 'read', callId: 'a', phase: 'input' }, { type: 'tool', name: 'write', callId: 'a', phase: 'input' }), null);
  assert.equal(coalesceDelta({ type: 'reasoning', partId: 'a', phase: 'delta', delta: 'x' }, { type: 'reasoning', partId: 'b', phase: 'delta', delta: 'y' }), null);
});

test('legacy text without a part id and fragments of different parts are never merged', () => {
  assert.equal(coalesceDelta({ type: 'text', delta: 'a' }, { type: 'text', delta: 'b' }), null);
  assert.equal(coalesceDelta({ type: 'text', delta: 'a', partId: '1' }, { type: 'text', delta: 'b', partId: '2' }), null);
  assert.equal(coalesceDelta({ type: 'reasoning', partId: '1', phase: 'start' }, { type: 'reasoning', partId: '1', phase: 'delta', delta: 'x' }), null);
  assert.equal(coalesceDelta({ type: 'tool', name: 'a', callId: '1', phase: 'input' }, { type: 'tool', name: 'a', callId: '1', phase: 'ready', input: {} }), null);
  assert.deepEqual(coalesceDelta({ type: 'text', delta: 'a', partId: '1' }, { type: 'text', delta: 'b', partId: '1' }), { type: 'text', delta: 'ab', partId: '1' });
});

test('compaction merges the fragments of finished runs only, keeps milestones and the latest cursor, and can be repeated', () => {
  const db = openDatabase(':memory:'), learning = new Learning(db);
  try {
    const space = learning.create({ name: 'A', goal: 'Goal' }), session = space.sessions[0]!.id;
    const done = 'done-run', live = 'live-run', task = 'task-run';
    seedRun(db, space.id, session, done, 'succeeded', streamedReply(done));
    seedTask(db, space.id, task, 'succeeded', streamedReply(task));
    const before = stored(db, 'agent_events', done), beforeTask = stored(db, 'task_events', task);
    const otherSession = space.sessions.find((s) => s.scope === 'route')!.id;
    seedRun(db, space.id, otherSession, live, 'running', streamedReply(live, 40, 'running'));
    const liveBefore = stored(db, 'agent_events', live);

    assert.ok(compactFinishedRuns(db) > 0);
    const after = stored(db, 'agent_events', done);
    assert.ok(after.length < before.length / 3, `${before.length} -> ${after.length}`);
    assert.equal(after.at(-1)!.seq, before.at(-1)!.seq, 'the latest cursor does not move');
    assert.deepEqual(project(done, after), project(done, before));
    assert.deepEqual(after.filter((e) => !['text', 'reasoning', 'tool'].includes(e.data.type)), before.filter((e) => !['text', 'reasoning', 'tool'].includes(e.data.type)), 'state and context events keep their rows');
    assert.deepEqual(project(task, stored(db, 'task_events', task)), project(task, beforeTask));
    assert.ok(stored(db, 'task_events', task).length < beforeTask.length / 3);
    assert.deepEqual(stored(db, 'agent_events', live), liveBefore, 'a run that is still going keeps every row');
    assert.equal((db.prepare('SELECT compacted FROM agent_runs WHERE id=?').get(live) as { compacted: number }).compacted, 0);
    assert.equal((db.prepare('SELECT compacted FROM agent_runs WHERE id=?').get(done) as { compacted: number }).compacted, 1);
    assert.equal(compactFinishedRuns(db), 0);
    assert.equal(compactRunEvents(db, runFamilies[0], space.id, done), 0);
  } finally { db.close(); }
});

test('a run is compacted only once it is old enough for no open page to hold a cursor inside it', () => {
  const db = openDatabase(':memory:'), learning = new Learning(db);
  try {
    const space = learning.create({ name: 'A', goal: 'Goal' }), recent = 'recent-run', old = 'old-run';
    const route = space.sessions.find((s) => s.scope === 'route')!.id;
    seedRun(db, space.id, space.sessions[0]!.id, recent, 'succeeded', streamedReply(recent));
    seedRun(db, space.id, route, old, 'succeeded', streamedReply(old));
    const hour = 60 * 60 * 1000;
    db.prepare('UPDATE agent_runs SET finished_at=? WHERE id=?').run(Date.now() - 10 * 60 * 1000, recent);
    db.prepare('UPDATE agent_runs SET finished_at=? WHERE id=?').run(Date.now() - 2 * hour, old);
    const count = (run: string) => (db.prepare('SELECT COUNT(*) AS n FROM agent_events WHERE run_id=?').get(run) as { n: number }).n;
    const rows = count(recent);
    compactFinishedRuns(db);
    assert.equal(count(recent), rows, 'ten minutes old: left as it was');
    assert.ok(count(old) < rows / 3, 'two hours old: merged');
    db.prepare('UPDATE agent_runs SET finished_at=NULL,created_at=? WHERE id=?').run(Date.now() - 3 * hour, recent);
    compactFinishedRuns(db);
    assert.ok(count(recent) < rows / 3, 'without a finish time the creation time counts');
  } finally { db.close(); }
});

test('a malformed event never stops compaction: the run is skipped and the others are still merged', () => {
  const db = openDatabase(':memory:'), learning = new Learning(db);
  try {
    const space = learning.create({ name: 'A', goal: 'Goal' });
    const sessions = [space.sessions[0]!.id, space.sessions.find((s) => s.scope === 'route')!.id, learning.createSession(space.id, { scope: 'intake', unitId: null, title: 'More' }).id];
    const [odd, broken, fine] = ['odd-run', 'broken-run', 'fine-run'];
    seedRun(db, space.id, sessions[0]!, odd, 'succeeded', streamedReply(odd));
    seedRun(db, space.id, sessions[1]!, broken, 'succeeded', streamedReply(broken));
    seedRun(db, space.id, sessions[2]!, fine, 'succeeded', streamedReply(fine));
    db.prepare("UPDATE agent_events SET value='null' WHERE run_id=? AND seq=3").run(odd); // Valid JSON, not an event.
    db.prepare('CREATE TRIGGER refuse_broken BEFORE DELETE ON agent_events WHEN OLD.run_id=\'broken-run\' BEGIN SELECT RAISE(ABORT, \'refused\'); END').run();
    const count = (run: string) => (db.prepare('SELECT COUNT(*) AS n FROM agent_events WHERE run_id=?').get(run) as { n: number }).n;
    const [oddRows, brokenRows] = [count(odd), count(broken)];
    const skip = new Set<string>();
    compactFinishedRuns(db, { minAgeMs: 0, skip });
    assert.ok(count(odd) < oddRows / 3, 'a row that is not an event is left alone and the rest merges');
    assert.equal(count(broken), brokenRows, 'a run that fails is rolled back whole');
    assert.ok(count(fine) < brokenRows / 3);
    assert.deepEqual([...skip].length, 1);
    assert.equal(db.prepare('SELECT compacted FROM agent_runs WHERE id=?').pluck().get(broken), 0, 'retried at the next start');
  } finally { db.close(); }
});

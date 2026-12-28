import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAgentEvent, type AgentDisplayPart, type AgentEventData } from '@teach-me-coding/contracts';
import { Learning } from '../modules/learning.js';
import { openDatabase } from './database.js';
import { coalesceDelta, compactFinishedRuns, compactRunEvents, runFamilies } from './run-events.js';
import { seedRun, seedTask, streamedReply } from './test-support.js';

const project = (run: string, events: { seq: number; data: AgentEventData }[]) =>
  events.reduce<AgentDisplayPart[]>((parts, { seq, data }) => applyAgentEvent(parts, { runId: run, seq, data }), []);
const stored = (db: ReturnType<typeof openDatabase>, table: string, run: string) =>
  (db.prepare(`SELECT seq,value FROM ${table} WHERE run_id=? ORDER BY seq`).all(run) as { seq: number; value: string }[]).map((r) => ({ seq: r.seq, data: JSON.parse(r.value) as AgentEventData }));

test('merging fragments of one part never changes what the events display', () => {
  // A small deterministic generator: random walks over parts, with fragments and milestones mixed.
  let state = 7;
  const next = (n: number) => (state = (state * 1103515245 + 12345) % 2147483648) % n;
  for (let round = 0; round < 200; round++) {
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
    const original = events.map((data, index) => ({ seq: index + 1, data }));
    // Merge exactly like the store does, keeping the last fragment's seq.
    const merged: typeof original = [];
    for (const item of original) {
      const last = merged.at(-1), combined = last ? coalesceDelta(last.data, item.data) : null;
      if (last && combined) merged[merged.length - 1] = { seq: item.seq, data: combined }; else merged.push(item);
    }
    assert.deepEqual(project('run', merged), project('run', original), `round ${round}`);
  }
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

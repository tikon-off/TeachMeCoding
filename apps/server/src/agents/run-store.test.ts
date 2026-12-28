import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Learning } from '../modules/learning.js';
import { openDatabase } from '../storage/database.js';
import { seedRun } from '../storage/test-support.js';
import { RunStore } from './run-store.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
function setup(flushMs = 20) {
  const db = openDatabase(':memory:'), learning = new Learning(db);
  const space = learning.create({ name: 'A', goal: 'Goal' }), session = space.sessions[0]!.id;
  const run = randomUUID();
  seedRun(db, space.id, session, run, 'running', []);
  return { db, store: new RunStore(db, flushMs), space: space.id, session, run };
}
const rows = (db: ReturnType<typeof openDatabase>) => db.prepare('SELECT seq,value FROM agent_events ORDER BY seq').all().map((r) => ({ seq: (r as { seq: number }).seq, ...JSON.parse((r as { value: string }).value) }));
const text = (delta: string, part = 'p') => ({ type: 'text', delta, partId: part }) as const;

test('streamed fragments are written together with the reply text, and every read or milestone writes the waiting ones first', async () => {
  const { db, store, space, run } = setup(5_000);
  try {
    for (let i = 0; i < 1000; i++) store.emit(space, run, text('x'), run);
    assert.equal(rows(db).length, 0, 'nothing is written per token');
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(run), '');
    const read = store.events(space, run).events;
    assert.equal(read.length, 1);
    assert.deepEqual(read[0]!.data, text('x'.repeat(1000)));
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(run), 'x'.repeat(1000));

    store.emit(space, run, text('a', 'q'), run);
    store.emit(space, run, { type: 'tool', name: 'read', phase: 'start', callId: 'c' });
    store.emit(space, run, text('b', 'q'), run);
    store.flush(space, run);
    assert.deepEqual(rows(db).slice(1).map((e) => [e.seq, e.type, e.delta ?? e.phase]), [[2, 'text', 'a'], [3, 'tool', 'start'], [4, 'text', 'b']], 'order is kept around a milestone');

    store.emit(space, run, text('c', 'r'), run);
    store.emit(space, run, text('d', 'other'), run);
    store.emit(space, run, text('e', 'other'), randomUUID());
    store.flush(space, run);
    assert.deepEqual(rows(db).slice(4).map((e) => [e.partId, e.delta]), [['r', 'c'], ['other', 'd'], ['other', 'e']], 'different parts and different replies are never merged');
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(run), 'x'.repeat(1000) + 'abcd');
  } finally { store.close(); db.close(); }
});

test('waiting fragments are written by a timer, by a size limit and when the store closes', async () => {
  const { db, store, space, run } = setup(20);
  try {
    store.emit(space, run, text('slow'), run);
    assert.equal(rows(db).length, 0);
    await wait(80);
    assert.deepEqual(rows(db).map((e) => e.delta), ['slow']);
    store.emit(space, run, text('y'.repeat(20_000), 'big'), run);
    assert.equal(rows(db).length, 2, 'a large burst is written at once');
    store.emit(space, run, text('tail', 'tail'), run);
    store.close();
    assert.equal(rows(db).length, 3);
    await wait(40);
    assert.equal(rows(db).length, 3, 'no timer is left behind');
  } finally { db.close(); }
});

const task = randomUUID();
test('the latest context is kept on the run row and a run is found in its own table family', () => {
  const { db, store, space, run } = setup();
  try {
    const context = { modelId: 'm', provider: 'p', contextWindow: 10, tokens: 3, phase: 'ready' as const, usage: null };
    assert.equal(store.get(space, run).context, undefined);
    store.emit(space, run, { type: 'context', context });
    store.emit(space, run, { type: 'context', context: { ...context, tokens: 4 } });
    assert.equal(store.get(space, run).context?.tokens, 4);
    db.prepare("INSERT INTO tasks VALUES (?,?,NULL,NULL,'lesson','pending')").run(space, task);
    db.prepare('INSERT INTO task_runs(space_id,id,input,created_at) VALUES (?,?,?,?)').run(space, task, '{}', 1);
    store.emit(space, task, { type: 'state', state: 'pending', error: null });
    assert.equal(db.prepare('SELECT COUNT(*) FROM task_events').pluck().get(), 1);
    assert.equal(store.tables(space, task).events, 'task_events');
    assert.throws(() => store.get(space, randomUUID()), { message: 'RUN_NOT_FOUND' });
  } finally { store.close(); db.close(); }
});

test('a failed write keeps the batch, retries it, and a run that cannot be saved ends without blocking its final state', () => {
  const { db, store, space, run } = setup(5_000);
  const prepare = db.prepare.bind(db);
  let failures = 1;
  (db as { prepare: unknown }).prepare = (sql: string) => {
    if (sql.startsWith('UPDATE messages SET text=text||?') && failures-- > 0) throw new Error('disk full');
    return prepare(sql);
  };
  try {
    store.emit(space, run, text('ONE-'), run);
    assert.throws(() => store.flush(space, run), /disk full/);
    assert.equal(rows(db).length, 0);
    store.emit(space, run, text('TWO'), run);
    store.flush(space, run);
    assert.deepEqual(rows(db).map((e) => e.delta), ['ONE-TWO'], 'nothing was lost by the failed attempt');
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(run), 'ONE-TWO');

    failures = Infinity;
    store.emit(space, run, text('LOST'), run);
    assert.throws(() => store.emit(space, run, { type: 'tool', name: 'read', phase: 'start', callId: 'c' }), /disk full/, 'a milestone cannot overtake text that is not saved');
    store.release(space, run);
    failures = 0;
    store.emit(space, run, { type: 'state', state: 'failed', error: null });
    assert.deepEqual(rows(db).map((e) => e.type), ['text', 'state'], 'the final state is recorded');
  } finally { store.close(); db.close(); }
});

test('a failed timer write is logged and retried, not dropped', async () => {
  const { db, store, space, run } = setup(10);
  const prepare = db.prepare.bind(db);
  let failures = 1;
  (db as { prepare: unknown }).prepare = (sql: string) => {
    if (sql.startsWith('UPDATE messages SET text=text||?') && failures-- > 0) throw new Error('disk full');
    return prepare(sql);
  };
  try {
    store.emit(space, run, text('kept'), run);
    await wait(60);
    assert.equal(rows(db).length, 0, 'the timer write failed');
    store.flush(space, run);
    assert.deepEqual(rows(db).map((e) => e.delta), ['kept']);
  } finally { store.close(); db.close(); }
});

test('a zero batch interval stores every fragment as its own event', () => {
  const { db, store, space, run } = setup(0);
  try {
    for (let i = 0; i < 5; i++) store.emit(space, run, text('x'), run);
    assert.equal(rows(db).length, 5);
    assert.equal(db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(run), 'xxxxx');
  } finally { store.close(); db.close(); }
});

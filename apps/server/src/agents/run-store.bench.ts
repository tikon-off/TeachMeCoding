// Micro-benchmark for the run persistence path. Not part of the test suite and never run in CI.
//   pnpm --filter @teach-me-coding/server bench            (defaults: 5000 deltas, 3 runs)
//   pnpm --filter @teach-me-coding/server bench -- --deltas=5000 --runs=3
// It streams synthetic text deltas through the real TeachingRuntime into a file-backed
// SQLite database and prints wall time, event-loop stalls, stored rows and database size.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { Learning } from '../modules/learning.js';
import { openDatabase } from '../storage/database.js';
import { TeachingRuntime } from './runtime.js';
import { reply, syntheticSource } from './test-support.js';

const arg = (name: string, fallback: number) => Number(process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback);
const deltas = arg('deltas', 5000), runs = arg('runs', 3);
const word = 'token ';

const dir = mkdtempSync(join(tmpdir(), 'tmc-bench-'));
const file = join(dir, 'app.db');
const db = openDatabase(file);
const learning = new Learning(db);
const space = learning.create({ name: 'Bench', goal: 'Benchmark the run store' });
learning.saveRequirement(space.id, { ...space.requirement, value: { rows: [{ question: 'What do you want to learn?', answer: 'Benchmark' }] } });
const session = space.sessions[0]!.id;

const runtime = new TeachingRuntime(learning, syntheticSource, { stream: () => {
  const stream = createAssistantMessageEventStream();
  const full = word.repeat(deltas), partial = reply([{ type: 'text', text: full }]);
  stream.push({ type: 'start', partial });
  stream.push({ type: 'text_start', contentIndex: 0, partial });
  for (let i = 0; i < deltas; i++) stream.push({ type: 'text_delta', contentIndex: 0, delta: word, partial });
  stream.push({ type: 'text_end', contentIndex: 0, content: full, partial });
  stream.push({ type: 'done', reason: 'stop', message: partial });
  return stream;
} });

const size = () => {
  db.pragma('wal_checkpoint(TRUNCATE)');
  const used = (db.pragma('page_count', { simple: true }) as number) - (db.pragma('freelist_count', { simple: true }) as number);
  return { fileKiB: Math.round(statSync(file).size / 1024), usedKiB: Math.round(used * (db.pragma('page_size', { simple: true }) as number) / 1024) };
};
const rows = (table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

// Event-loop health: a 5 ms timer. Its longest gap is how long HTTP, terminals and
// server-sent events were starved while the run streamed. The fake provider delivers
// every delta at once, so this is a worst case: a real provider leaves gaps between tokens.
let last = performance.now(), maxGap = 0, ticks = 0;
const heartbeat = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; ticks++; }, 5);
const started = performance.now();
for (let i = 0; i < runs; i++) {
  const draft = learning.session(space.id, session).draft.revision;
  const { run } = runtime.submit(space.id, session, randomUUID(), { text: `Long reply ${i}`, quote: null, draftRevision: draft });
  await runtime.idle(run.id);
}
const wall = performance.now() - started;
clearInterval(heartbeat);
maxGap = Math.max(maxGap, performance.now() - last); // A loop starved to the end never ticks again.
const text = learning.session(space.id, session).messages.filter((m) => m.role === 'agent').map((m) => m.text.length);
await runtime.close();

console.log(JSON.stringify({
  deltasPerRun: deltas, runs,
  wallMs: Math.round(wall), msPerDelta: +(wall / (deltas * runs)).toFixed(3),
  timerTicks: ticks, longestEventLoopStallMs: Math.round(maxGap),
  eventRows: rows('agent_events'), agentTextLengths: text, sizeAfterRuns: size(),
}, null, 1));
db.close();

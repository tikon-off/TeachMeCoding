import type Database from 'better-sqlite3';
import type { AgentContext, AgentEventData } from '@remind-me-how-to-code/contracts';

/** A reply the way a streaming run records it: milestones around many one-token fragments. */
export function streamedReply(run: string, tokens = 40, state: 'succeeded' | 'running' = 'succeeded'): AgentEventData[] {
  const text = (part: number, word: string) => ({ type: 'text', delta: word, partId: `${run}:1:text:${part}` }) as const;
  const tool = (extra: Partial<Extract<AgentEventData, { type: 'tool' }>>) => ({ type: 'tool', name: 'read', callId: `${run}:1:tool-input:2`, phase: 'input', ...extra }) as AgentEventData;
  const context = (tokensUsed: number): AgentContext => ({ modelId: 'm', provider: 'p', contextWindow: 1000, tokens: tokensUsed, phase: 'ready', usage: null });
  return [
    { type: 'state', state: 'pending', error: null }, { type: 'state', state: 'running', error: null },
    { type: 'context', context: context(10) },
    { type: 'reasoning', partId: `${run}:1:reasoning:0`, phase: 'start' },
    ...Array.from({ length: tokens }, (_, i): AgentEventData => ({ type: 'reasoning', partId: `${run}:1:reasoning:0`, phase: 'delta', delta: `think${i} ` })),
    { type: 'reasoning', partId: `${run}:1:reasoning:0`, phase: 'end' },
    ...Array.from({ length: tokens }, (_, i) => text(1, `word${i} `)),
    tool({}), ...Array.from({ length: 5 }, (_, i) => tool({ inputDelta: ['{"a"', ':', '"b', 'c"', '}'][i] })),
    tool({ phase: 'ready', input: { a: 'bc' } }), tool({ phase: 'start', input: { a: 'bc' } }), tool({ phase: 'end', failed: false }),
    { type: 'context', context: context(99) },
    ...Array.from({ length: tokens }, (_, i) => text(3, `later${i} `)),
    ...(state === 'running' ? [] : [{ type: 'context', context: context(120) } as AgentEventData, { type: 'state', state, error: null } as AgentEventData]),
  ];
}

/** Insert a conversation run with its reply message and events, using only columns that exist in every schema version. */
export function seedRun(db: Database.Database, space: string, session: string, id: string, state: 'running' | 'succeeded' | 'failed', events: AgentEventData[]) {
  db.prepare("INSERT INTO runs VALUES (?,?,NULL,?,'intake',?)").run(space, id, session, state);
  db.prepare('INSERT INTO agent_runs(space_id,id,input,created_at) VALUES (?,?,?,?)').run(space, id, '{}', 1);
  db.prepare("INSERT INTO messages VALUES (?,?,?,'agent',?,NULL,2)").run(space, session, id, '');
  events.forEach((data, index) => db.prepare('INSERT INTO agent_events VALUES (?,?,?,?)').run(space, id, index + 1, JSON.stringify(data)));
}
/** The same for a standalone task. */
export function seedTask(db: Database.Database, space: string, id: string, state: 'running' | 'succeeded', events: AgentEventData[]) {
  db.prepare("INSERT INTO tasks VALUES (?,?,NULL,NULL,'lesson',?)").run(space, id, state);
  db.prepare('INSERT INTO task_runs(space_id,id,input,created_at) VALUES (?,?,?,?)').run(space, id, '{}', 1);
  events.forEach((data, index) => db.prepare('INSERT INTO task_events VALUES (?,?,?,?)').run(space, id, index + 1, JSON.stringify(data)));
}

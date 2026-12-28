import type Database from 'better-sqlite3';
import type { AgentEventData } from '@remind-me-how-to-code/contracts';
import { log } from '../logging/logger.js';

/** The two parallel table families that hold a run: conversation runs and standalone tasks. */
export const runFamilies = [
  { work: 'runs', run: 'agent_runs', events: 'agent_events', messages: 'agent_messages', manifests: 'context_manifests' },
  { work: 'tasks', run: 'task_runs', events: 'task_events', messages: 'task_messages', manifests: 'task_manifests' },
] as const;
export type RunTables = (typeof runFamilies)[number];

/** Streamed fragments of one display part. Everything else is a milestone and keeps its own row. */
export function isDelta(data: AgentEventData) {
  if (data.type === 'text') return data.partId !== undefined;
  if (data.type === 'reasoning') return data.phase === 'delta';
  return data.type === 'tool' && data.phase === 'input' && data.callId !== undefined && data.input === undefined;
}

const join = (a?: string, b?: string) => a === undefined && b === undefined ? undefined : (a ?? '') + (b ?? '');

/**
 * Merge two consecutive fragments of the same part into one event that applyAgentEvent
 * projects exactly like the pair does; null when they belong to different parts.
 */
export function coalesceDelta(a: AgentEventData, b: AgentEventData): AgentEventData | null {
  if (!isDelta(a) || !isDelta(b)) return null;
  if (a.type === 'text' && b.type === 'text' && a.partId === b.partId) return { ...a, delta: a.delta + b.delta };
  if (a.type === 'reasoning' && b.type === 'reasoning' && a.partId === b.partId) {
    const delta = join(a.delta, b.delta);
    return { ...a, ...(delta === undefined ? {} : { delta }) };
  }
  if (a.type === 'tool' && b.type === 'tool' && a.callId === b.callId && a.name === b.name) {
    const inputDelta = join(a.inputDelta, b.inputDelta);
    return { ...a, ...(inputDelta === undefined ? {} : { inputDelta }) };
  }
  return null;
}

/**
 * Collapse runs of consecutive fragments of a finished run into one row each. The merged row keeps
 * the last fragment's seq, so the run's latest cursor never moves and a reader that has applied
 * every earlier event still ends up with the same display parts. Returns the number of rows removed.
 */
export function compactRunEvents(db: Database.Database, tables: RunTables, space: string, run: string) {
  const rows = db.prepare(`SELECT seq,value FROM ${tables.events} WHERE space_id=? AND run_id=? ORDER BY seq`).all(space, run) as { seq: number; value: string }[];
  const drop = db.prepare(`DELETE FROM ${tables.events} WHERE space_id=? AND run_id=? AND seq=?`);
  const save = db.prepare(`UPDATE ${tables.events} SET value=? WHERE space_id=? AND run_id=? AND seq=?`);
  let removed = 0;
  let group: { merged: AgentEventData; last: number; seqs: number[] } | undefined;
  const close = () => {
    if (group && group.seqs.length) {
      for (const seq of group.seqs) drop.run(space, run, seq);
      save.run(JSON.stringify(group.merged), space, run, group.last);
      removed += group.seqs.length;
    }
    group = undefined;
  };
  for (const row of rows) {
    const data = JSON.parse(row.value) as AgentEventData | null;
    if (typeof data !== 'object' || data === null) { close(); continue; } // Not an event: leave the row alone.
    const merged = group ? coalesceDelta(group.merged, data) : null;
    if (group && merged) { group.seqs.push(group.last); group.merged = merged; group.last = row.seq; continue; }
    close();
    if (isDelta(data)) group = { merged: data, last: row.seq, seqs: [] };
  }
  close();
  return removed;
}

/** A reader may hold a cursor inside a finished run's fragments, so a run is merged only once it is this old. */
export const compactionAgeMs = 60 * 60 * 1000;

/**
 * Compact the finished runs that have not been compacted yet and ended at least `minAgeMs` ago (a run
 * that predates the finish timestamp counts from its creation). Runs still in progress are never touched.
 * Every run is its own transaction: one that fails is logged and skipped, never blocking the caller.
 */
export function compactFinishedRuns(db: Database.Database, options: { minAgeMs?: number; skip?: Set<string> } = {}) {
  const cutoff = Date.now() - (options.minAgeMs ?? compactionAgeMs);
  let removed = 0;
  for (const tables of runFamilies) {
    const ids = db.prepare(`SELECT a.space_id AS space,a.id FROM ${tables.run} a JOIN ${tables.work} w ON w.space_id=a.space_id AND w.id=a.id
      WHERE a.compacted=0 AND w.state NOT IN ('pending','running') AND COALESCE(a.finished_at,a.created_at)<=?`).all(cutoff) as { space: string; id: string }[];
    for (const { space, id } of ids) {
      if (options.skip?.has(`${space}\0${id}`)) continue;
      try {
        db.transaction(() => {
          removed += compactRunEvents(db, tables, space, id);
          db.prepare(`UPDATE ${tables.run} SET compacted=1 WHERE space_id=? AND id=?`).run(space, id);
        })();
      } catch (error) {
        options.skip?.add(`${space}\0${id}`);
        log.error('Could not compact a finished run; its events are left as they are.', error);
      }
    }
  }
  return removed;
}

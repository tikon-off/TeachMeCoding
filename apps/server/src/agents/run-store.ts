import type Database from 'better-sqlite3';
import { businessErrorResponse, idSchema, type AgentContext, type AgentEventData, type AgentRun, type BusinessErrorDetail, type RunEvents } from '@remind-me-how-to-code/contracts';
import { BusinessError } from '../modules/learning.js';
import { log } from '../logging/logger.js';
import { coalesceDelta, compactFinishedRuns, isDelta, runFamilies, type RunTables } from '../storage/run-events.js';

/** How long streamed fragments may wait in memory before they are written as one event; 0 writes each one at once. */
export const defaultFlushMs = 75;
// A long burst is written early so a crash loses little and memory stays small.
const flushBytes = 16 * 1024;

const weight = (data: AgentEventData) => ((data.type === 'tool' ? data.inputDelta : 'delta' in data ? data.delta : '') ?? '').length + 1;
interface Pending { space: string; run: string; data: AgentEventData; messageId?: string; bytes: number; timer?: NodeJS.Timeout }

/**
 * Durable state of runs: which table family a run lives in, its row, its event log and the
 * hot path that appends events. Streamed fragments (text, reasoning and tool-input deltas) are
 * merged in memory and written as one event every few dozen milliseconds, so a long reply costs
 * a handful of writes instead of one transaction per token. Any other event, a read of the log,
 * a stop and the end of a run write the waiting fragments first, so order and cursors hold.
 */
export class RunStore {
  private families = new Map<string, RunTables>();
  private pending = new Map<string, Pending>();
  private uncompactable = new Set<string>();
  constructor(private db: Database.Database, private flushMs = defaultFlushMs) {}

  /** A run's table family never changes, so it is looked up once. */
  tables(space: string, run: string): RunTables {
    const key = `${space}\0${run}`;
    let found = this.families.get(key);
    if (!found) {
      found = runFamilies.find((family) => this.db.prepare(`SELECT 1 FROM ${family.run} WHERE space_id=? AND id=?`).get(space, run));
      if (!found) return runFamilies[0]; // Unknown run: callers report RUN_NOT_FOUND.
      if (this.families.size >= 500) this.families.delete(this.families.keys().next().value!);
      this.families.set(key, found);
    }
    return found;
  }

  get(space: string, id: string): AgentRun {
    idSchema.parse(space); idSchema.parse(id);
    const tables = this.tables(space, id);
    const row = this.db.prepare(`SELECT r.id,r.unit_id AS unitId,r.session_id AS sessionId,r.kind,r.state,
      a.error,a.cancelled,a.created_at AS createdAt,json_extract(a.input,'$.evaluation.submission.id') AS resultId,a.context
      FROM ${tables.work} r JOIN ${tables.run} a ON a.space_id=r.space_id AND a.id=r.id
      WHERE r.space_id=? AND r.id=?`).get(space, id) as (Omit<AgentRun, 'cancelled' | 'context' | 'error'> & { cancelled: number; context: string | null; error: string | null }) | undefined;
    if (!row) throw new BusinessError(404, { code: 'RUN_NOT_FOUND' });
    const { context, error, ...run } = row;
    let failure: BusinessErrorDetail | null = null;
    if (error) {
      failure = { code: 'MODEL_RUN_INVALID' };
      try {
        const detail = JSON.parse(error) as BusinessErrorDetail;
        if (typeof detail?.code === 'string') failure = businessErrorResponse(detail) as BusinessErrorDetail;
      } catch { /* Unstructured stored failures have no trustworthy semantic identity. */ }
    }
    return { ...run, error: failure,
      cancelled: !!row.cancelled, ...(context ? { context: JSON.parse(context) as AgentContext } : {}) };
  }

  events(space: string, id: string, after = 0): RunEvents {
    const run = this.get(space, id);
    if (!Number.isSafeInteger(after) || after < 0) throw new BusinessError(400, { code: 'INVALID_EVENT_CURSOR' });
    this.flush(space, id);
    const rows = this.db.prepare(`SELECT seq,value FROM ${this.tables(space, id).events} WHERE space_id=? AND run_id=? AND seq>? ORDER BY seq LIMIT 500`)
      .all(space, id, after) as { seq: number; value: string }[];
    return { run, events: rows.map((r) => ({ runId: id, seq: r.seq, data: JSON.parse(r.value) as AgentEventData })) };
  }

  /** `messageId` is the reply row that a text fragment also extends. */
  emit(space: string, id: string, data: AgentEventData, messageId?: string) {
    const key = `${space}\0${id}`, waiting = this.pending.get(key);
    if (!isDelta(data)) { this.flush(space, id); this.write(space, id, data); return; }
    const merged = waiting && waiting.messageId === messageId ? coalesceDelta(waiting.data, data) : null;
    if (waiting && merged) { waiting.data = merged; waiting.bytes += weight(data); }
    else {
      this.flush(space, id);
      const timer = this.flushMs > 0 ? setTimeout(() => this.flushQuietly(space, id), this.flushMs) : undefined;
      timer?.unref();
      this.pending.set(key, { space, run: id, data, messageId, bytes: weight(data), timer });
    }
    if (this.flushMs <= 0 || this.pending.get(key)!.bytes >= flushBytes) this.flush(space, id);
  }

  /**
   * Write the fragments that are waiting for this run, if any. They leave memory only once the write
   * has committed: a failure throws and the batch stays for the next attempt, so text is never dropped
   * silently and the run ends as failed instead of as a succeeded run with a hole in its reply.
   */
  flush(space: string, id: string) {
    const key = `${space}\0${id}`, waiting = this.pending.get(key);
    if (!waiting) return;
    this.db.transaction(() => {
      if (waiting.messageId !== undefined && waiting.data.type === 'text') {
        this.db.prepare('UPDATE messages SET text=text||? WHERE space_id=? AND id=?').run(waiting.data.delta, space, waiting.messageId);
      }
      this.write(space, id, waiting.data);
    })();
    this.pending.delete(key);
    clearTimeout(waiting.timer);
  }

  /**
   * A run that already failed or was stopped must still record its final state, so a batch that cannot
   * be written is dropped here (and logged) instead of blocking that state.
   */
  release(space: string, id: string) {
    try { this.flush(space, id); }
    catch (error) {
      log.error('Could not save streamed run output; it is dropped because the run is ending.', error);
      const waiting = this.pending.get(`${space}\0${id}`);
      clearTimeout(waiting?.timer);
      this.pending.delete(`${space}\0${id}`);
    }
  }

  /** Write everything that is waiting and stop the timers; used when the runtime closes. */
  close() {
    for (const { space, run } of [...this.pending.values()]) this.release(space, run);
  }

  // The batch stays in memory after a failed timer write; the next event, read or the end of the run
  // retries it and fails the run if it still cannot be saved.
  private flushQuietly(space: string, id: string) {
    try { this.flush(space, id); } catch (error) { log.error('Could not save streamed run output; will retry.', error); }
  }

  private write(space: string, id: string, data: AgentEventData) {
    const tables = this.tables(space, id);
    this.db.prepare(`INSERT INTO ${tables.events} SELECT ?,?,COALESCE(MAX(seq),0)+1,? FROM ${tables.events} WHERE space_id=? AND run_id=?`)
      .run(space, id, JSON.stringify(data), space, id);
    if (data.type === 'context') this.db.prepare(`UPDATE ${tables.run} SET context=? WHERE space_id=? AND id=?`).run(JSON.stringify(data.context), space, id);
  }

  /**
   * Merge the fragments of finished runs that are old enough for no open page to hold a cursor inside
   * them (see compactFinishedRuns). A run that cannot be compacted is skipped until the next start.
   */
  compactFinished() {
    compactFinishedRuns(this.db, { skip: this.uncompactable });
  }
}

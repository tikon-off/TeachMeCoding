import { lstatSync, mkdirSync, realpathSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import Database from 'better-sqlite3';
import { openDatabase } from './database.js';
import { sealToolCalls } from './agent-messages.js';
import { compactFinishedRuns } from './run-events.js';

// A saved response only matters to a client retrying the same request; a week is far longer than any retry.
const requestRetentionMs = 7 * 24 * 60 * 60 * 1000;

const inUse = 'Data directory is already in use. Stop the other instance or choose another RMHTC_DATA_DIR.';

const legacyName = '.teach-me-coding', currentName = '.remind-me-how-to-code';
const exists = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const absolute = (root: string) => {
  if (!isAbsolute(root)) throw new Error('RMHTC_DATA_DIR must be an absolute path. Keep learning data outside the source checkout.');
  return root;
};

// Before the rename the default folder was ~/.teach-me-coding. Remove the move and the fallback below in the release
// after the deprecated TMC_* variables are removed.
function moveLegacyDataDirectory(oldPath: string, newPath: string, warn: (line: string) => void): string {
  if (!exists(oldPath)) return newPath;
  if (exists(newPath)) {
    warn(`Both ${newPath} and ${oldPath} exist. Using ${newPath}; ${oldPath} is left untouched and can be removed once you no longer need it.`);
    return newPath;
  }
  // Take the instance lock of the old folder so a running instance is never moved from under itself. The lock
  // belongs to the file, not the path, so it stays held across the rename.
  const lockInfo = lstatSync(join(oldPath, 'app.lock'), { throwIfNoEntry: false });
  if (lockInfo && !lockInfo.isFile()) return oldPath; // opening it reports the unusual file
  let lock: Database.Database;
  try { lock = new Database(join(oldPath, 'app.lock'), { timeout: 0 }); }
  catch (error) {
    // Another instance may have moved the folder between the check above and this open. The data is then in the
    // new folder; going back to the old path would create an empty folder there and split the data.
    if (!exists(oldPath)) return newPath;
    return keepOld(oldPath, newPath, warn, error);
  }
  try {
    try { lock.exec('BEGIN EXCLUSIVE'); } catch { throw new Error(inUse); }
    try { renameSync(oldPath, newPath); }
    catch (error) { return keepOld(oldPath, newPath, warn, error); }
    warn(`Moved the data directory from ${oldPath} to ${newPath}.`);
    return newPath;
  } finally { lock.close(); }
}

function keepOld(oldPath: string, newPath: string, warn: (line: string) => void, error: unknown): string {
  warn(`Could not move ${oldPath} to ${newPath} (${error instanceof Error ? error.message : String(error)}). Continuing with ${oldPath}.`);
  return oldPath;
}

/** Where the data lives, without changing anything on disk. Until the first server start has moved it, the old folder counts. */
export function dataDirectory(environment: NodeJS.ProcessEnv = process.env, home = homedir()) {
  const configured = environment.RMHTC_DATA_DIR;
  if (configured !== undefined) return absolute(configured);
  const current = join(home, currentName), legacy = join(home, legacyName);
  return !exists(current) && exists(legacy) ? legacy : current;
}

/** Server startup only: moves the old default folder to the new path when needed, then returns the data directory. */
export function prepareDataDirectory(environment: NodeJS.ProcessEnv = process.env, options: { home?: string; warn?: (line: string) => void } = {}) {
  const configured = environment.RMHTC_DATA_DIR;
  if (configured !== undefined) return absolute(configured);
  const home = options.home ?? homedir();
  return moveLegacyDataDirectory(join(home, legacyName), join(home, currentName), options.warn ?? console.warn);
}

export function openDataDirectory(directory: string) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const root = realpathSync(directory);
  for (const name of ['app.db', 'app.db-wal', 'app.db-shm', 'app.db-journal', 'app.lock', 'app.lock-journal', 'credentials.json', 'mcp.json', 'search.json']) {
    const info = lstatSync(join(root, name), { throwIfNoEntry: false });
    if (info && (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1)) throw new Error('Data files must be regular files, not links.');
  }
  // A separate SQLite exclusive lock is released by the OS even after SIGKILL.
  // It covers migrations and the full lifetime, not just individual app.db writes.
  const lock = new Database(join(root, 'app.lock'), { timeout: 0 });
  try { lock.exec('BEGIN EXCLUSIVE'); }
  catch { lock.close(); throw new Error(inUse); }
  try {
    const db = openDatabase(join(root, 'app.db'));
    try {
      // Housekeeping before recovery, so runs interrupted by this very start keep their original events.
      db.prepare('DELETE FROM requests WHERE created_at<?').run(Date.now() - requestRetentionMs);
      compactFinishedRuns(db);
      db.transaction(() => {
        db.prepare(`UPDATE code_executions SET value=json_set(value,'$.state','interrupted') WHERE json_extract(value,'$.state') IN ('pending','running')`).run();
        db.prepare(`UPDATE action_proposals SET value=json_set(value,'$.state',
          CASE json_extract(value,'$.state') WHEN 'running' THEN 'interrupted' ELSE 'expired' END)
          WHERE json_extract(value,'$.state') IN ('pending','running')`).run();
        db.prepare(`INSERT INTO task_events(space_id,run_id,seq,value)
          SELECT a.space_id,a.id,COALESCE((SELECT MAX(seq) FROM task_events e WHERE e.space_id=a.space_id AND e.run_id=a.id),0)+1,
            '{"type":"state","state":"interrupted","error":{"code":"RUN_RESTARTED"}}'
          FROM task_runs a JOIN tasks t ON t.space_id=a.space_id AND t.id=a.id WHERE t.state IN ('pending','running')`).run();
        db.prepare(`UPDATE task_runs SET error='{"code":"RUN_RESTARTED"}',finished_at=${Date.now()}
          WHERE (space_id,id) IN (SELECT space_id,id FROM tasks WHERE state IN ('pending','running'))`).run();
        db.prepare(`INSERT INTO agent_events(space_id,run_id,seq,value)
          SELECT a.space_id,a.id,COALESCE((SELECT MAX(seq) FROM agent_events e WHERE e.space_id=a.space_id AND e.run_id=a.id),0)+1,
            '{"type":"state","state":"interrupted","error":{"code":"RUN_RESTARTED"}}'
          FROM agent_runs a JOIN runs r ON r.space_id=a.space_id AND r.id=a.id WHERE r.state IN ('pending','running')`).run();
        db.prepare(`UPDATE agent_runs SET error='{"code":"RUN_RESTARTED"}',finished_at=${Date.now()}
          WHERE (space_id,id) IN (SELECT space_id,id FROM runs WHERE state IN ('pending','running'))`).run();
        db.prepare("UPDATE runs SET state='interrupted' WHERE state IN ('pending','running')").run();
        db.prepare("UPDATE tasks SET state='interrupted' WHERE state IN ('pending','running')").run();
        for (const [work, messages] of [['runs', 'agent_messages'], ['tasks', 'task_messages']] as const) {
          const interrupted = db.prepare(`SELECT space_id,id FROM ${work} WHERE state='interrupted'`).all() as { space_id: string; id: string }[];
          for (const row of interrupted) sealToolCalls(db, messages, row.space_id, row.id);
        }
      })();
    } catch (error) { db.close(); throw error; }
    let closed = false;
    return { root, db, close() {
      if (closed) return;
      closed = true;
      try { db.close(); } finally { lock.close(); }
    } };
  } catch (error) { lock.close(); throw error; }
}

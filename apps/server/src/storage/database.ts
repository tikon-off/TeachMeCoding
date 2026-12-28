import { existsSync, renameSync, rmSync } from 'node:fs';
import Database from 'better-sqlite3';

// Convert old content once, including technical details previously kept outside the table.
const legacyRequirement = (value: string, intake: string) => `json_object('rows', json((
  SELECT json_group_array(json_object('question', field.key, 'answer', field.value))
  FROM json_each(json_object(
    'Learning goal', json_extract(${value}, '$.goal'),
    'Existing background', json_extract(${value}, '$.background'),
    'Desired outcome', json_extract(${value}, '$.outcome'),
    'Schedule', json_extract(${value}, '$.schedule'),
    'Learning target', json_extract(${intake}, '$.target.name'),
    'Applicable version', json_extract(${intake}, '$.target.version'),
    'Learning scope', json_extract(${intake}, '$.target.scope')
  )) AS field WHERE field.value IS NOT NULL AND trim(field.value) != ''
)))`;

// Migrations are append-only. Each version, including user_version, commits atomically.
// A version is SQL text, or a function when the change cannot be written as SQL alone.
export type Migration = string | ((db: Database.Database) => void);
export const migrations: Migration[] = [
  `CREATE TABLE spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
   CREATE TABLE requirements (space_id TEXT PRIMARY KEY REFERENCES spaces(id), revision INTEGER NOT NULL DEFAULT 0,
     confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1)), value TEXT NOT NULL CHECK(json_valid(value)));
   CREATE TABLE routes (space_id TEXT PRIMARY KEY REFERENCES spaces(id), revision INTEGER NOT NULL DEFAULT 0, content TEXT CHECK(json_valid(content)));
   CREATE TABLE units (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'not_started'
     CHECK(status IN ('not_started','learning','needs_work','passed','skipped')), PRIMARY KEY(space_id,id));
   CREATE TABLE sessions (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope IN ('intake','route','unit')),
     unit_id TEXT, title TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, draft TEXT NOT NULL DEFAULT '{"text":"","quote":null,"routeSuggestion":""}',
     PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id),
     CHECK((scope='unit' AND unit_id IS NOT NULL) OR (scope!='unit' AND unit_id IS NULL)));
   CREATE TABLE messages (space_id TEXT NOT NULL, session_id TEXT NOT NULL, id TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('user','agent')),
     text TEXT NOT NULL, quote TEXT CHECK(json_valid(quote)), created_at INTEGER NOT NULL, PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id));
   CREATE TABLE lessons (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)),
     PRIMARY KEY(space_id,unit_id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   CREATE TABLE assessment_specs (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)),
     PRIMARY KEY(space_id,unit_id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   CREATE TABLE assessment_drafts (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0,
     answers TEXT NOT NULL DEFAULT '{"q1":"","q2":""}', PRIMARY KEY(space_id,unit_id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   CREATE TABLE assessments (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, id TEXT NOT NULL, attempt INTEGER NOT NULL CHECK(attempt>0),
     answers TEXT NOT NULL CHECK(json_valid(answers)), result TEXT NOT NULL CHECK(json_valid(result)), created_at INTEGER NOT NULL,
     PRIMARY KEY(space_id,id), UNIQUE(space_id,unit_id,attempt), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   CREATE TABLE proposals (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, session_id TEXT NOT NULL,
     base_revision INTEGER NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)), state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied')),
     PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id));
   CREATE TABLE tasks (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, unit_id TEXT, session_id TEXT, kind TEXT NOT NULL,
     state TEXT NOT NULL CHECK(state IN ('pending','running','succeeded','failed','interrupted')), PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id), FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id));
   CREATE TABLE runs (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, unit_id TEXT, session_id TEXT NOT NULL, kind TEXT NOT NULL,
     state TEXT NOT NULL CHECK(state IN ('pending','running','succeeded','failed','interrupted')), PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id), FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id));
   CREATE UNIQUE INDEX one_active_run ON runs(space_id,session_id) WHERE state IN ('pending','running');
   CREATE TABLE requests (key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, response TEXT NOT NULL CHECK(json_valid(response)));`,
  `CREATE TABLE agent_runs (space_id TEXT NOT NULL, id TEXT NOT NULL, input TEXT NOT NULL CHECK(json_valid(input)),
     error TEXT, cancelled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,id) REFERENCES runs(space_id,id));
   CREATE TABLE agent_events (space_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
     PRIMARY KEY(space_id,run_id,seq), FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   CREATE TABLE agent_messages (space_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, format_version INTEGER NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,run_id,seq), FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   CREATE TABLE context_manifests (space_id TEXT NOT NULL, run_id TEXT NOT NULL, request INTEGER NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,run_id,request), FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));`,
  `ALTER TABLE proposals ADD COLUMN requirement_revision INTEGER;`,
  `ALTER TABLE lessons ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE lesson_versions (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, revision INTEGER NOT NULL, content TEXT NOT NULL,
     PRIMARY KEY(space_id,unit_id,revision), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   INSERT INTO lesson_versions SELECT space_id,unit_id,revision,content FROM lessons;
   CREATE TABLE conclusions (space_id TEXT NOT NULL, id TEXT NOT NULL, unit_id TEXT NOT NULL, run_id TEXT NOT NULL, text TEXT NOT NULL,
     revision INTEGER NOT NULL DEFAULT 0, adopted INTEGER NOT NULL DEFAULT 0, sources TEXT NOT NULL CHECK(json_valid(sources)),
     PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id), FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   CREATE UNIQUE INDEX one_active_task ON tasks(space_id,unit_id,kind) WHERE state IN ('pending','running');
   CREATE TABLE task_runs (space_id TEXT NOT NULL, id TEXT NOT NULL, input TEXT NOT NULL CHECK(json_valid(input)),
     error TEXT, cancelled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,id) REFERENCES tasks(space_id,id));
   CREATE TABLE task_events (space_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
     PRIMARY KEY(space_id,run_id,seq), FOREIGN KEY(space_id,run_id) REFERENCES task_runs(space_id,id));
   CREATE TABLE task_messages (space_id TEXT NOT NULL, run_id TEXT NOT NULL, seq INTEGER NOT NULL, format_version INTEGER NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,run_id,seq), FOREIGN KEY(space_id,run_id) REFERENCES task_runs(space_id,id));
   CREATE TABLE task_manifests (space_id TEXT NOT NULL, run_id TEXT NOT NULL, request INTEGER NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)),
     PRIMARY KEY(space_id,run_id,request), FOREIGN KEY(space_id,run_id) REFERENCES task_runs(space_id,id));`,
  `ALTER TABLE assessment_specs ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
   CREATE TABLE assessment_versions (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, revision INTEGER NOT NULL,
     content TEXT NOT NULL CHECK(json_valid(content)), rubric TEXT CHECK(json_valid(rubric)), sources TEXT CHECK(json_valid(sources)),
     PRIMARY KEY(space_id,unit_id,revision), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));
   INSERT INTO assessment_versions SELECT space_id,unit_id,revision,content,NULL,NULL FROM assessment_specs;
   CREATE TABLE submissions (space_id TEXT NOT NULL, unit_id TEXT NOT NULL, id TEXT NOT NULL, attempt INTEGER NOT NULL,
     spec_revision INTEGER NOT NULL, draft_revision INTEGER NOT NULL, answers TEXT NOT NULL CHECK(json_valid(answers)),
     evidence TEXT NOT NULL CHECK(json_valid(evidence)), answer_hash TEXT NOT NULL, created_at INTEGER NOT NULL,
     PRIMARY KEY(space_id,id), UNIQUE(space_id,unit_id,attempt),
     FOREIGN KEY(space_id,unit_id,spec_revision) REFERENCES assessment_versions(space_id,unit_id,revision));`,
  `CREATE TABLE action_proposals (space_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id), FOREIGN KEY(space_id,run_id) REFERENCES runs(space_id,id));`,
  `CREATE TABLE code_executions (space_id TEXT NOT NULL, id TEXT NOT NULL, unit_id TEXT NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,unit_id) REFERENCES units(space_id,id));`,
  `CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL CHECK(json_valid(value)));`,
  `ALTER TABLE requirements ADD COLUMN intake TEXT CHECK(json_valid(intake));
   ALTER TABLE routes ADD COLUMN intake TEXT CHECK(json_valid(intake));
   ALTER TABLE proposals ADD COLUMN intake TEXT CHECK(json_valid(intake));
   CREATE TABLE research_dossiers (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, revision INTEGER NOT NULL,
     run_id TEXT NOT NULL, value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,id,revision),
     FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   CREATE TABLE intake_questions (space_id TEXT NOT NULL, id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT NOT NULL,
     value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,id),
     FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id), FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   CREATE UNIQUE INDEX one_pending_question ON intake_questions(space_id,session_id) WHERE json_extract(value,'$.state')='pending';`,
  `CREATE TABLE research_dossiers_next (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, revision INTEGER NOT NULL,
     run_id TEXT, value TEXT NOT NULL CHECK(json_valid(value)), PRIMARY KEY(space_id,id,revision),
     FOREIGN KEY(space_id,run_id) REFERENCES agent_runs(space_id,id));
   INSERT INTO research_dossiers_next SELECT * FROM research_dossiers;
   DROP TABLE research_dossiers;
   ALTER TABLE research_dossiers_next RENAME TO research_dossiers;`,
  `UPDATE requirements SET value = ${legacyRequirement('requirements.value', 'requirements.intake')}
     WHERE json_type(value, '$.rows') IS NULL;
   ${['agent_runs', 'task_runs'].map((table) => `UPDATE ${table} SET input = json_set(input, '$.requirement.value',
     ${legacyRequirement("json_extract(input, '$.requirement.value')", "json_extract(input, '$.requirement.intake')")})
     WHERE json_type(input, '$.requirement.value') = 'object' AND json_type(input, '$.requirement.value.rows') IS NULL;
   UPDATE ${table} SET input = json_remove(input, '$.requirement.intake.target', '$.route.intake.target', '$.research.target');`).join('\n')}
   UPDATE requirements SET intake = json_remove(intake, '$.target') WHERE intake IS NOT NULL;
   UPDATE routes SET intake = json_remove(intake, '$.target') WHERE intake IS NOT NULL;
   UPDATE proposals SET intake = json_remove(intake, '$.target') WHERE intake IS NOT NULL;
   UPDATE research_dossiers SET value = json_remove(value, '$.target');`,
  `CREATE TABLE proposals_next (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL, session_id TEXT NOT NULL,
     base_revision INTEGER NOT NULL, content TEXT NOT NULL CHECK(json_valid(content)),
     state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','rejected','superseded')),
     requirement_revision INTEGER, intake TEXT CHECK(json_valid(intake)), run_id TEXT, feedback TEXT NOT NULL DEFAULT '',
     PRIMARY KEY(space_id,id), FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id),
     FOREIGN KEY(space_id,run_id) REFERENCES runs(space_id,id));
   INSERT INTO proposals_next(space_id,id,session_id,base_revision,content,state,requirement_revision,intake)
     SELECT p.space_id,p.id,p.session_id,p.base_revision,p.content,
       CASE WHEN p.state='pending' AND p.rowid != COALESCE((
         SELECT MAX(candidate.rowid) FROM proposals candidate JOIN routes r ON r.space_id=candidate.space_id
           JOIN requirements q ON q.space_id=candidate.space_id
         WHERE candidate.space_id=p.space_id AND candidate.state='pending'
           AND candidate.base_revision=r.revision AND candidate.requirement_revision=q.revision
       ),-1) THEN 'superseded' ELSE p.state END,
       p.requirement_revision,p.intake FROM proposals p ORDER BY p.rowid;
   DROP TABLE proposals;
   ALTER TABLE proposals_next RENAME TO proposals;
   CREATE UNIQUE INDEX one_pending_route_proposal ON proposals(space_id) WHERE state='pending';`,
  `CREATE TABLE lesson_proposals (space_id TEXT NOT NULL REFERENCES spaces(id), id TEXT NOT NULL,
     unit_id TEXT NOT NULL, session_id TEXT NOT NULL, run_id TEXT, task_id TEXT,
     base_revision INTEGER NOT NULL CHECK(base_revision>0), requirement_revision INTEGER NOT NULL, route_revision INTEGER NOT NULL,
     content TEXT NOT NULL CHECK(json_valid(content)), note TEXT NOT NULL DEFAULT '',
     reference_versions TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(reference_versions)),
     state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','rejected','superseded')), feedback TEXT NOT NULL DEFAULT '',
     PRIMARY KEY(space_id,id), CHECK((run_id IS NOT NULL) != (task_id IS NOT NULL)),
     FOREIGN KEY(space_id,unit_id,base_revision) REFERENCES lesson_versions(space_id,unit_id,revision),
     FOREIGN KEY(space_id,session_id) REFERENCES sessions(space_id,id),
     FOREIGN KEY(space_id,run_id) REFERENCES runs(space_id,id), FOREIGN KEY(space_id,task_id) REFERENCES tasks(space_id,id));
   CREATE UNIQUE INDEX one_pending_lesson_proposal ON lesson_proposals(space_id) WHERE state='pending';
   CREATE TRIGGER pending_lesson_insert BEFORE INSERT ON lesson_proposals
     WHEN NEW.state='pending' AND EXISTS(SELECT 1 FROM proposals WHERE space_id=NEW.space_id AND state='pending')
     BEGIN SELECT RAISE(ABORT, 'A content proposal is already pending'); END;
   CREATE TRIGGER pending_lesson_update BEFORE UPDATE OF state,space_id ON lesson_proposals
     WHEN NEW.state='pending' AND EXISTS(SELECT 1 FROM proposals WHERE space_id=NEW.space_id AND state='pending')
     BEGIN SELECT RAISE(ABORT, 'A content proposal is already pending'); END;
   CREATE TRIGGER pending_route_insert BEFORE INSERT ON proposals
     WHEN NEW.state='pending' AND EXISTS(SELECT 1 FROM lesson_proposals WHERE space_id=NEW.space_id AND state='pending')
     BEGIN SELECT RAISE(ABORT, 'A content proposal is already pending'); END;
   CREATE TRIGGER pending_route_update BEFORE UPDATE OF state,space_id ON proposals
     WHEN NEW.state='pending' AND EXISTS(SELECT 1 FROM lesson_proposals WHERE space_id=NEW.space_id AND state='pending')
     BEGIN SELECT RAISE(ABORT, 'A content proposal is already pending'); END;`,
  // Run hot path: keep each run's latest context next to the run instead of searching its events,
  // and timestamp idempotency records so they can expire. Schema only: merging the per-token events
  // of old finished runs (compactFinishedRuns) happens at startup, run by run, outside this transaction,
  // because SQLite rolls the whole transaction back on a full disk and a caught error would hide that.
  (db) => {
    for (const table of ['agent_runs', 'task_runs']) {
      const events = table === 'agent_runs' ? 'agent_events' : 'task_events';
      db.exec(`ALTER TABLE ${table} ADD COLUMN context TEXT CHECK(json_valid(context));
        ALTER TABLE ${table} ADD COLUMN compacted INTEGER NOT NULL DEFAULT 0 CHECK(compacted IN (0,1));
        ALTER TABLE ${table} ADD COLUMN finished_at INTEGER;
        UPDATE ${table} SET context=(SELECT json_extract(e.value,'$.context') FROM ${events} e
          WHERE e.space_id=${table}.space_id AND e.run_id=${table}.id AND json_extract(e.value,'$.type')='context' ORDER BY e.seq DESC LIMIT 1);`);
    }
    // Existing keys start their retention period at the upgrade, not at some unknown earlier date.
    db.exec(`ALTER TABLE requests ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
      UPDATE requests SET created_at=CAST(strftime('%s','now') AS INTEGER)*1000;`);
  },
];

export function migrate(db: Database.Database, versions: readonly Migration[] = migrations) {
  const version = db.pragma('user_version', { simple: true }) as number;
  if (version > versions.length) throw new Error('Database was created by a newer application; upgrade before opening it.');
  for (let index = version; index < versions.length; index++) {
    try {
      db.transaction(() => {
        const step = versions[index]!;
        if (typeof step === 'string') db.exec(step); else step(db);
        // SQLite ends the transaction itself on some errors (a full disk); a version recorded after that
        // would commit outside it and claim a schema that was rolled back.
        if (!db.inTransaction) throw new Error('The migration transaction ended before the version was recorded.');
        db.pragma(`user_version = ${index + 1}`);
      })();
    } catch (cause) {
      throw new Error(`Database migration ${index + 1} failed; existing data was preserved.`, { cause });
    }
  }
}

/** Migration 14 only changes the schema, but the startup merging of stored events that follows cannot be undone. */
const backupBefore = 14;

/** Write a consistent snapshot of the open database to a new file. */
export type DatabaseCopier = (db: Database.Database, to: string) => void;
const vacuumInto: DatabaseCopier = (db, to) => { db.prepare('VACUUM INTO ?').run(to); };

export function openDatabase(path: string, copyDatabase: DatabaseCopier = vacuumInto) {
  const db = new Database(path);
  try {
    backUpBefore(db, path, copyDatabase);
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    migrate(db);
    db.pragma('journal_mode = WAL');
    return db;
  } catch (error) { db.close(); throw error; }
}

// A copy of the database as the previous version left it, kept next to it. It is written under a
// temporary name and renamed only when complete, so a failed copy (a full disk) never looks like one.
// An existing copy is trusted only if it opens and holds an older, non-empty database. If no trusted
// copy can be made the upgrade does not start, and neither does any merging. VACUUM INTO is synchronous;
// better-sqlite3's backup() is asynchronous and the database opens synchronously.
function backUpBefore(db: Database.Database, path: string, copyDatabase: DatabaseCopier) {
  const version = db.pragma('user_version', { simple: true }) as number;
  if (path === ':memory:' || path === '' || version === 0 || version >= backupBefore) return;
  const copy = `${path}.before-migration-${backupBefore}`, partial = `${copy}.tmp`;
  if (isOlderCopy(copy)) return;
  try {
    rmSync(copy, { force: true });
    rmSync(partial, { force: true });
    copyDatabase(db, partial);
    renameSync(partial, copy);
  } catch (cause) {
    try { rmSync(partial, { force: true }); } catch { /* Nothing more to clean up. */ }
    throw new Error(`Could not save a copy of the database before migration ${backupBefore}; existing data was preserved.`, { cause });
  }
}

function isOlderCopy(file: string) {
  if (!existsSync(file)) return false;
  let copy: Database.Database | undefined;
  try {
    copy = new Database(file, { readonly: true, fileMustExist: true });
    const version = copy.pragma('user_version', { simple: true }) as number;
    return version > 0 && version < backupBefore && !!copy.prepare("SELECT 1 FROM sqlite_master WHERE name='spaces'").get();
  } catch { return false; }
  finally { copy?.close(); }
}

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyAgentEvent, createSessionSchema, routeContentSchema, saveRequirementSchema, type AgentDisplayPart } from '@teach-me-coding/contracts';
import { migrate, migrations, openDatabase } from './database.js';
import { compactFinishedRuns } from './run-events.js';
import { Learning } from '../modules/learning.js';
import { RunStore } from '../agents/run-store.js';
import { seedRun, seedTask, streamedReply } from './test-support.js';

test('schema enforces cross-space ownership and atomically rolls back incomplete routes', () => {
  const db = openDatabase(':memory:');
  try {
    db.prepare('INSERT INTO spaces VALUES (?,?,?)').run('a', 'Rust', 1);
    db.prepare('INSERT INTO spaces VALUES (?,?,?)').run('b', 'Python', 2);
    db.prepare('INSERT INTO units(space_id,id) VALUES (?,?)').run('a', 'u1');
    db.prepare('INSERT INTO units(space_id,id) VALUES (?,?)').run('b', 'u2');
    const session = db.prepare('INSERT INTO sessions(space_id,id,scope,unit_id,title) VALUES (?,?,?,?,?)');
    session.run('a', 'sa', 'unit', 'u1', 'A');
    session.run('b', 'sb', 'unit', 'u2', 'B');
    assert.throws(() => session.run('a', 'wrong', 'unit', 'u2', 'Wrong'), /FOREIGN KEY/);
    assert.throws(() => session.run('b', 'missing', 'unit', 'absent', 'Missing'), /FOREIGN KEY/);
    assert.throws(() => db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('a', 'sb', 'm', 'user', 'wrong', null, 1), /FOREIGN KEY/);
    assert.throws(() => db.transaction(() => {
      db.prepare('INSERT INTO routes(space_id,revision,content) VALUES (?,0,?)').run('a', '{"note":"incomplete"}');
      db.prepare('INSERT INTO units(space_id,id) VALUES (?,?)').run('a', 'u3');
      session.run('a', 'invalid', 'unit', 'missing', 'Broken');
    })(), /FOREIGN KEY/);
    assert.equal(db.prepare('SELECT * FROM routes').all().length, 0);
    assert.equal(db.prepare("SELECT * FROM units WHERE id='u3'").all().length, 0);
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { db.close(); }
});

test('public request schemas reject invalid scopes, absent fields and leaked internal fields', () => {
  assert.equal(createSessionSchema.safeParse({ scope: 'unit', unitId: null, title: 'x' }).success, false);
  assert.equal(createSessionSchema.safeParse({ scope: 'route', unitId: randomUUID(), title: 'x' }).success, false);
  assert.equal(saveRequirementSchema.safeParse({ revision: 0, confirmed: false, value: { goal: 'x' } }).success, false);
  assert.equal(routeContentSchema.safeParse({ note: '', stages: [], piState: {} }).success, false);
  assert.equal(createSessionSchema.safeParse({ scope: 'intake', unitId: null, title: 'Requirement' }).success, true);
});

test('migration 11 preserves each frozen baseline and document pin while moving old technical metadata into plain answers', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  migrate(db, migrations.slice(0, 10));
  const space = randomUUID(), session = randomUUID(), run = randomUUID(), task = randomUUID(), document = randomUUID();
  const researchRef = { id: document, revision: 2 };
  const target = { kind: 'technology', name: 'Cedar <edges>', version: '4.7.2', scope: '  Chunked parsing\r\n' };
  const intake = { target, researchRef };
  const current = { goal: 'Now I want to tidy the ledger', background: '', outcome: 'Keep corrupt records', schedule: 'Fridays, 50 minutes' };
  const original = { revision: 3, confirmed: false, value: { goal: '  Originally wanted to write a parser\r\n', background: 'Knows loops', outcome: '', schedule: '' }, intake };
  const research = { id: document, revision: 2, target, content: '\r\n# Old research\r\n\r\nThe research body is kept as is.\r\n', hash: 'existing-hash', runId: run, createdAt: 71 };
  const frozen = { requirement: original, route: { revision: 2, intake, content: null }, research,
    submitted: { text: 'The original question must not change', quote: null }, references: [{ source: 'code', label: 'sample.ts', text: 'const a = 17;' }] };
  try {
    db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(space, 'Old content', 19);
    db.prepare('INSERT INTO requirements VALUES (?,8,1,?,?)').run(space, JSON.stringify(current), JSON.stringify(intake));
    db.prepare('INSERT INTO routes VALUES (?,2,NULL,?)').run(space, JSON.stringify(intake));
    db.prepare("INSERT INTO sessions(space_id,id,scope,title) VALUES (?,?,'intake','Old session')").run(space, session);
    db.prepare("INSERT INTO runs VALUES (?,?,NULL,?,'intake','failed')").run(space, run, session);
    db.prepare('INSERT INTO agent_runs VALUES (?,?,?,NULL,0,23)').run(space, run, JSON.stringify(frozen));
    db.prepare("INSERT INTO tasks VALUES (?,?,NULL,NULL,'lesson','failed')").run(space, task);
    db.prepare('INSERT INTO task_runs VALUES (?,?,?,NULL,0,29)').run(space, task, JSON.stringify(frozen));
    db.prepare('INSERT INTO research_dossiers VALUES (?,?,?,?,?)').run(space, document, 2, run, JSON.stringify(research));
    for (const [id, value] of [['empty', { goal: '', background: '', outcome: '', schedule: '' }], ['new', { rows: [{ question: 'New question', answer: 'New content' }] }]] as const) {
      db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(id, id, 31);
      db.prepare('INSERT INTO requirements VALUES (?,0,0,?,NULL)').run(id, JSON.stringify(value));
    }
    migrate(db, migrations.slice(0, 11));
    const read = (table: string, id: string, column: string) => JSON.parse((db.prepare(`SELECT ${column} AS value FROM ${table} WHERE ${table === 'requirements' || table === 'routes' ? 'space_id' : 'id'}=?`).get(id) as { value: string }).value);
    assert.equal(db.pragma('user_version', { simple: true }), 11);
    assert.deepEqual(read('requirements', space, 'value'), { rows: [
      { question: 'Learning goal', answer: 'Now I want to tidy the ledger' }, { question: 'Desired outcome', answer: 'Keep corrupt records' },
      { question: 'Schedule', answer: 'Fridays, 50 minutes' }, { question: 'Learning target', answer: 'Cedar <edges>' },
      { question: 'Applicable version', answer: '4.7.2' }, { question: 'Learning scope', answer: '  Chunked parsing\r\n' },
    ] });
    const rows = [
      { question: 'Learning goal', answer: '  Originally wanted to write a parser\r\n' }, { question: 'Existing background', answer: 'Knows loops' },
      { question: 'Learning target', answer: 'Cedar <edges>' }, { question: 'Applicable version', answer: '4.7.2' },
      { question: 'Learning scope', answer: '  Chunked parsing\r\n' },
    ];
    const { target: _target, ...documentValue } = research;
    for (const [table, id] of [['agent_runs', run], ['task_runs', task]]) assert.deepEqual(read(table!, id!, 'input'), {
      ...frozen, requirement: { ...original, value: { rows }, intake: { researchRef } },
      route: { ...frozen.route, intake: { researchRef } }, research: documentValue,
    });
    assert.deepEqual(read('research_dossiers', document, 'value'), documentValue);
    assert.deepEqual(read('requirements', 'empty', 'value'), { rows: [] });
    assert.deepEqual(read('requirements', 'new', 'value'), { rows: [{ question: 'New question', answer: 'New content' }] });
    assert.deepEqual(read('requirements', space, 'intake'), { researchRef });
    assert.deepEqual(read('routes', space, 'intake'), { researchRef });
    assert.deepEqual(db.prepare('SELECT revision,confirmed FROM requirements WHERE space_id=?').get(space), { revision: 8, confirmed: 1 });
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    const before = db.prepare('SELECT * FROM agent_runs').all();
    migrate(db, migrations.slice(0, 11));
    assert.deepEqual(db.prepare('SELECT * FROM agent_runs').all(), before);
  } finally { db.close(); }
});

test('migration 12 preserves proposal history and applied routes, keeps only the latest matching pending per space, and enforces terminal states', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  migrate(db, migrations.slice(0, 11));
  const spaces = [randomUUID(), randomUUID(), randomUUID()], sessions = spaces.map(() => randomUUID());
  const content = JSON.stringify({ note: '  Historical rationale\r\n', stages: [{ id: randomUUID(), title: 'Stage',
    units: [{ id: randomUUID(), title: 'Unit', summary: 'Exact history', goals: ['Original goal'] }] }] });
  const intake = '{"researchRef":null}';
  const insert = db.prepare('INSERT INTO proposals(space_id,id,session_id,base_revision,requirement_revision,content,intake,state) VALUES (?,?,?,?,?,?,?,?)');
  const add = (index: number, route: number, requirement: number | null, state = 'pending') => {
    const id = randomUUID();
    insert.run(spaces[index], id, sessions[index], route, requirement, content, intake, state);
    return id;
  };
  try {
    for (const [index, space] of spaces.entries()) {
      db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(space, `Legacy ${index}`, index);
      db.prepare('INSERT INTO requirements VALUES (?,7,1,?,?)').run(space, '{"rows":[{"question":"Goal?","answer":"Learn"}]}', intake);
      db.prepare('INSERT INTO routes VALUES (?,3,?,?)').run(space, content, intake);
      db.prepare("INSERT INTO sessions(space_id,id,scope,title) VALUES (?,?,'route','Route')").run(space, sessions[index]);
    }
    const applied = add(0, 0, 1, 'applied');
    const older = add(0, 3, 7), latest = add(0, 3, 7);
    const staleRoute = add(0, 2, 7), staleRequirement = add(0, 3, 6), missingRequirement = add(0, 3, null);
    const otherLatest = add(1, 3, 7);
    const allStale = add(2, 0, 7);
    const before = db.prepare('SELECT * FROM proposals ORDER BY rowid').all() as Record<string, unknown>[];
    const routes = db.prepare('SELECT * FROM routes ORDER BY rowid').all();
    assert.throws(() => migrate(db, [...migrations.slice(0, 11), `${migrations[11]}\nSELECT * FROM injected_missing_table;`]), /migration 12 failed/);
    assert.equal(db.pragma('user_version', { simple: true }), 11);
    assert.deepEqual(db.prepare('SELECT * FROM proposals ORDER BY rowid').all(), before, 'Failed rebuild must preserve all old rows and schema.');
    migrate(db, migrations.slice(0, 12));
    assert.equal(db.pragma('user_version', { simple: true }), 12);
    assert.deepEqual(db.prepare('SELECT * FROM routes ORDER BY rowid').all(), routes);
    const after = db.prepare('SELECT * FROM proposals ORDER BY rowid').all();
    assert.deepEqual(after, before.map((row) => ({ ...row, state: row.id === applied ? 'applied'
      : new Set<string>([latest, otherLatest]).has(row.id as string) ? 'pending' : 'superseded', run_id: null, feedback: '' })));
    // The historical SQL assertions stay pinned to 12; current business code
    // must use the full current schema, including later append-only migrations.
    migrate(db);
    const learning = new Learning(db);
    for (const id of [older, staleRoute, staleRequirement, missingRequirement, allStale]) {
      const space = id === allStale ? spaces[2]! : spaces[0]!;
      assert.throws(() => learning.applyProposal(space, id), { message: 'ROUTE_PROPOSAL_CANNOT_APPLY' });
      assert.throws(() => learning.rejectProposal(space, id, {}), { message: 'ROUTE_PROPOSAL_CANNOT_DECIDE' });
    }
    assert.equal(learning.space(spaces[0]!).proposals.find((proposal) => proposal.id === latest)!.state, 'pending');
    assert.throws(() => add(0, 3, 7), /UNIQUE constraint/);
    learning.rejectProposal(spaces[0]!, latest, { feedback: 'Saved after upgrade' });
    learning.rejectProposal(spaces[0]!, latest, { feedback: 'Saved after upgrade' });
    assert.throws(() => learning.applyProposal(spaces[0]!, latest), { message: 'ROUTE_PROPOSAL_CANNOT_APPLY' });
    assert.doesNotThrow(() => add(0, 3, 7), 'Terminal decisions release the unique pending slot.');
    assert.deepEqual(db.pragma('foreign_key_check'), []);
    const stable = db.prepare('SELECT * FROM proposals ORDER BY rowid').all();
    migrate(db);
    assert.deepEqual(db.prepare('SELECT * FROM proposals ORDER BY rowid').all(), stable);
    assert.equal(learning.space(spaces[0]!).proposals.find((proposal) => proposal.id === applied)!.state, 'applied');
  } finally { db.close(); }
});

test('migration 13 preserves every existing row and prevents concurrent route and lesson review at the storage boundary', () => {
  const db = new Database(':memory:'); db.pragma('foreign_keys = ON');
  migrate(db, migrations.slice(0, 12));
  const body = JSON.stringify({ title: 'Legacy title', intro: '  Exact intro\r\n', blocks: [{ type: 'p', text: 'Original body' }] });
  try {
    db.prepare('INSERT INTO spaces VALUES (?,?,?)').run('space', 'Existing learning', 17);
    db.prepare('INSERT INTO requirements VALUES (?,3,1,?,NULL)').run('space', '{"rows":[{"question":"Goal?","answer":"Learn"}]}');
    db.prepare('INSERT INTO routes VALUES (?,2,?,NULL)').run('space', '{"note":"Existing","stages":[]}');
    db.prepare("INSERT INTO units(space_id,id,status) VALUES (?,?,'passed')").run('space', 'unit');
    db.prepare('INSERT INTO lessons VALUES (?,?,?,4)').run('space', 'unit', body);
    db.prepare('INSERT INTO lesson_versions VALUES (?,?,4,?)').run('space', 'unit', body);
    db.prepare("INSERT INTO sessions(space_id,id,scope,unit_id,title) VALUES (?,?,'unit',?,?)").run('space', 'session', 'unit', 'Saved conversation');
    db.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('space', 'session', 'message', 'user', 'Saved question', null, 23);
    db.prepare('INSERT INTO assessment_drafts VALUES (?,?,7,?)').run('space', 'unit', '{"q1":"Saved answer","q2":"print(17)\\n"}');
    db.prepare('INSERT INTO assessments VALUES (?,?,?,1,?,?,29)').run('space', 'unit', 'record', '{"q1":"Prior answer","q2":""}', '{"result":"pass","summary":"Historical"}');
    db.prepare("INSERT INTO tasks VALUES (?,?,?,NULL,'lesson','succeeded')").run('space', 'task', 'unit');
    db.prepare("INSERT INTO proposals(space_id,id,session_id,base_revision,requirement_revision,content) VALUES (?,?,?,2,3,?)").run('space', 'route', 'session', '{"note":"Pending route","stages":[]}');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[];
    const before = tables.map(({ name }) => ({ name, rows: db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() }));
    assert.throws(() => migrate(db, [...migrations.slice(0, 12), `${migrations[12]}\nSELECT * FROM injected_missing_table;`]), /migration 13 failed/);
    assert.equal(db.pragma('user_version', { simple: true }), 12);
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='lesson_proposals'").get(), undefined);
    migrate(db, migrations.slice(0, 13));
    assert.equal(db.pragma('user_version', { simple: true }), 13);
    for (const { name, rows } of before) assert.deepEqual(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(), rows, name);
    const lesson = db.prepare(`INSERT INTO lesson_proposals(space_id,id,unit_id,session_id,task_id,base_revision,requirement_revision,route_revision,content)
      VALUES ('space',?,'unit','session','task',4,3,2,'{"title":"New","content":"Complete replacement"}')`);
    assert.throws(() => lesson.run('lesson'), /already pending/);
    db.prepare("UPDATE proposals SET state='rejected' WHERE id='route'").run();
    lesson.run('lesson');
    assert.throws(() => lesson.run('another'), /UNIQUE constraint/);
    assert.throws(() => db.prepare("UPDATE proposals SET state='pending' WHERE id='route'").run(), /already pending/);
    db.prepare("UPDATE lesson_proposals SET state='rejected' WHERE id='lesson'").run();
    db.prepare("UPDATE proposals SET state='pending' WHERE id='route'").run();
    assert.throws(() => db.prepare("UPDATE lesson_proposals SET state='pending' WHERE id='lesson'").run(), /already pending/);
    assert.deepEqual(db.pragma('foreign_key_check'), []);
  } finally { db.close(); }
});

test('a database created by v0.2.0 upgrades in place: same replies, merged per-token events, new run columns, timestamped idempotency records', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmc-upgrade-'));
  const path = join(root, 'app.db');
  const legacy = new Database(path);
  const [space, intake, route, finished, unfinished, task] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  const v020 = 13; // user_version written by v0.2.0; migrations are append-only, so its schema is the first 13 steps.
  try {
    legacy.pragma('foreign_keys = ON');
    migrate(legacy, migrations.slice(0, v020));
    assert.equal(legacy.pragma('user_version', { simple: true }), v020);
    assert.ok(migrations.length > v020);
    legacy.exec(`INSERT INTO spaces VALUES ('${space}','Old learning',5);
      INSERT INTO requirements(space_id,value) VALUES ('${space}','{"rows":[]}');
      INSERT INTO routes(space_id) VALUES ('${space}');
      INSERT INTO sessions(space_id,id,scope,title) VALUES ('${space}','${intake}','intake',''),('${space}','${route}','route','');
      INSERT INTO requests VALUES ('key-1','fingerprint-1','{"saved":"first"}'),('key-2','fingerprint-2','{"saved":"second"}');`);
    seedRun(legacy, space, intake, finished, 'succeeded', streamedReply(finished, 120));
    seedRun(legacy, space, route, unfinished, 'running', streamedReply(unfinished, 30, 'running'));
    seedTask(legacy, space, task, 'succeeded', streamedReply(task, 60));
    legacy.prepare('UPDATE messages SET text=? WHERE id=?').run(Array.from({ length: 120 }, (_, i) => `word${i} `).join('') + Array.from({ length: 120 }, (_, i) => `later${i} `).join(''), finished);
    const view = (db: Database.Database) => { const learning = new Learning(db);
      return { intake: learning.session(space, intake), route: learning.session(space, route) }; };
    const before = view(legacy);
    const rowsBefore = (legacy.prepare('SELECT COUNT(*) AS n FROM agent_events').get() as { n: number }).n;
    const lastSeq = (db: Database.Database) => db.prepare('SELECT run_id,MAX(seq) AS seq FROM agent_events GROUP BY run_id ORDER BY run_id').all();
    const cursorsBefore = lastSeq(legacy);
    const taskBefore = legacy.prepare('SELECT seq,value FROM task_events ORDER BY seq').all() as { seq: number; value: string }[];
    legacy.close();

    const db = openDatabase(path);
    try {
      assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
      assert.equal(db.prepare('SELECT COUNT(*) FROM agent_events').pluck().get(), rowsBefore, 'the migration itself changes the schema only');
      compactFinishedRuns(db); // What the start of the server does right after opening.
      assert.deepEqual(view(db), before, 'every reply, part, status and resume cursor reads exactly as before');
      assert.deepEqual(lastSeq(db), cursorsBefore, 'a client holding a saved cursor still resumes from the same place');
      const rowsAfter = (db.prepare('SELECT COUNT(*) AS n FROM agent_events').get() as { n: number }).n;
      assert.ok(rowsAfter < rowsBefore / 2, `${rowsBefore} -> ${rowsAfter}`);
      const count = (run: string) => (db.prepare('SELECT COUNT(*) AS n FROM agent_events WHERE run_id=?').get(run) as { n: number }).n;
      assert.equal(count(unfinished), streamedReply(unfinished, 30, 'running').length, 'a run that was still going is left alone for the restart recovery');
      assert.equal(db.prepare('SELECT compacted FROM agent_runs WHERE id=?').pluck().get(finished), 1);
      assert.equal(db.prepare('SELECT compacted FROM agent_runs WHERE id=?').pluck().get(unfinished), 0);
      const taskAfter = db.prepare('SELECT seq,value FROM task_events ORDER BY seq').all() as { seq: number; value: string }[];
      assert.ok(taskAfter.length < taskBefore.length / 2);
      const project = (rows: { seq: number; value: string }[]) => rows.reduce<AgentDisplayPart[]>((parts, r) => applyAgentEvent(parts, { runId: task, seq: r.seq, data: JSON.parse(r.value) }), []);
      assert.deepEqual(project(taskAfter), project(taskBefore));
      // The newest context moved next to the run, so reading a run never searches its events.
      assert.deepEqual(new RunStore(db).get(space, finished).context, { modelId: 'm', provider: 'p', contextWindow: 1000, tokens: 120, phase: 'ready', usage: null });
      assert.deepEqual(db.prepare('SELECT key,fingerprint,response FROM requests ORDER BY key').all(),
        [{ key: 'key-1', fingerprint: 'fingerprint-1', response: '{"saved":"first"}' }, { key: 'key-2', fingerprint: 'fingerprint-2', response: '{"saved":"second"}' }]);
      assert.ok((db.prepare('SELECT MIN(created_at) AS t FROM requests').get() as { t: number }).t > Date.now() - 60_000, 'saved responses start their retention at the upgrade');
      assert.deepEqual(db.pragma('foreign_key_check'), []);
      // The merging cannot be undone, so a copy of the database as v0.2.0 left it is kept next to it, once.
      const copy = new Database(`${path}.before-migration-14`, { readonly: true });
      try {
        assert.equal(copy.pragma('user_version', { simple: true }), v020);
        assert.equal(copy.prepare('SELECT COUNT(*) FROM agent_events').pluck().get(), rowsBefore);
      } finally { copy.close(); }
    } finally { db.close(); }
    openDatabase(path).close();
    assert.equal(new Database(`${path}.before-migration-14`, { readonly: true }).prepare('SELECT COUNT(*) FROM agent_events').pluck().get(), rowsBefore, 'the copy is made once and never replaced');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a stored event that is not an event does not stop the upgrade, and a new database gets no copy', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmc-upgrade-odd-'));
  const [space, session, run] = Array.from({ length: 3 }, () => randomUUID()) as [string, string, string];
  try {
    const fresh = openDatabase(join(root, 'fresh.db')); fresh.close();
    assert.equal(existsSync(join(root, 'fresh.db.before-migration-14')), false);
    const path = join(root, 'app.db'), legacy = new Database(path);
    legacy.pragma('foreign_keys = ON');
    migrate(legacy, migrations.slice(0, 13));
    legacy.exec(`INSERT INTO spaces VALUES ('${space}','Old',5); INSERT INTO requirements(space_id,value) VALUES ('${space}','{"rows":[]}');
      INSERT INTO routes(space_id) VALUES ('${space}'); INSERT INTO sessions(space_id,id,scope,title) VALUES ('${space}','${session}','intake','');`);
    seedRun(legacy, space, session, run, 'succeeded', streamedReply(run, 50));
    legacy.prepare("UPDATE agent_events SET value='null' WHERE seq=3").run();
    legacy.close();
    const db = openDatabase(path);
    try {
      assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
      compactFinishedRuns(db);
      assert.ok((db.prepare('SELECT COUNT(*) FROM agent_events').pluck().get() as number) < 40, 'the rest of the run was still merged');
    } finally { db.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function legacyFile(root: string) {
  const path = join(root, 'app.db'), legacy = new Database(path);
  const space = randomUUID();
  migrate(legacy, migrations.slice(0, 13));
  legacy.exec(`INSERT INTO spaces VALUES ('${space}','Existing learning',5);`);
  legacy.close();
  return { path, copy: `${path}.before-migration-14`, bytes: readFileSync(path), space };
}
const withUserVersion = (file: string, version: number) => { const db = new Database(file); migrate(db, migrations.slice(0, version)); db.close(); };

test('a failed copy leaves the database untouched, no copy that could be trusted, and the upgrade does not start', () => {
  const root = mkdtempSync(join(tmpdir(), 'tmc-copy-fail-'));
  try {
    const { path, copy, bytes } = legacyFile(root);
    // A full disk leaves a partial file behind and then fails.
    const failing = (_db: Database.Database, to: string) => { writeFileSync(to, ''); throw new Error('database or disk is full'); };
    assert.throws(() => openDatabase(path, failing), /Could not save a copy of the database before migration 14; existing data was preserved/);
    assert.deepEqual(readFileSync(path), bytes, 'the database file is byte for byte what it was');
    assert.equal(existsSync(copy), false);
    assert.equal(existsSync(`${copy}.tmp`), false);
    // The next start makes the copy again and only then upgrades.
    openDatabase(path).close();
    assert.equal(new Database(copy, { readonly: true }).pragma('user_version', { simple: true }), 13);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an existing copy is trusted only if it opens and holds an older, non-empty database', () => {
  for (const [name, make] of [
    ['empty file', (file: string) => writeFileSync(file, '')],
    ['not a database', (file: string) => writeFileSync(file, 'this is not sqlite')],
    ['a database that was never migrated', (file: string) => new Database(file).close()],
    ['a newer database', (file: string) => withUserVersion(file, migrations.length)],
  ] as const) {
    const root = mkdtempSync(join(tmpdir(), 'tmc-copy-trust-'));
    try {
      const { path, copy, space } = legacyFile(root);
      make(copy);
      openDatabase(path).close();
      const remade = new Database(copy, { readonly: true });
      try {
        assert.equal(remade.pragma('user_version', { simple: true }), 13, name);
        assert.equal(remade.prepare('SELECT id FROM spaces').pluck().get(), space, name);
      } finally { remade.close(); }
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  const root = mkdtempSync(join(tmpdir(), 'tmc-copy-keep-'));
  try {
    const { path, copy } = legacyFile(root);
    withUserVersion(copy, 12); // A real older copy is kept as it is.
    const before = readFileSync(copy);
    openDatabase(path).close();
    assert.deepEqual(readFileSync(copy), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failure inside migration 14, even one SQLite handles by rolling back itself, never records the new version', () => {
  const db = new Database(':memory:');
  try {
    migrate(db, migrations.slice(0, 13));
    const schema = () => (db.prepare("SELECT sql FROM sqlite_master WHERE name='agent_runs'").pluck().get() as string);
    const before = schema();
    assert.throws(() => migrate(db, [...migrations.slice(0, 13), (d) => { d.exec('ALTER TABLE agent_runs ADD COLUMN extra TEXT'); throw new Error('boom'); }]), /migration 14 failed/);
    assert.equal(db.pragma('user_version', { simple: true }), 13);
    assert.equal(schema(), before);
    // A full disk rolls the transaction back and the error is caught inside the step: the step then ends normally.
    assert.throws(() => migrate(db, [...migrations.slice(0, 13), (d) => { d.exec('ALTER TABLE agent_runs ADD COLUMN extra TEXT'); d.exec('ROLLBACK'); }]), /migration 14 failed/);
    assert.equal(db.pragma('user_version', { simple: true }), 13);
    assert.equal(schema(), before);
    migrate(db);
    assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
  } finally { db.close(); }
});

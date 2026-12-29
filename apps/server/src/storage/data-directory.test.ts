import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { dataDirectory, openDataDirectory, prepareDataDirectory } from './data-directory.js';
import { migrate, migrations, openDatabase } from './database.js';
import { seedRun, streamedReply } from './test-support.js';

test('data root configuration and instance lock are independent of source/cwd and close is idempotent', () => {
  const home = mkdtempSync(join(tmpdir(), 'rmhtc-home-'));
  try { assert.equal(dataDirectory({}, home), join(home, '.remind-me-how-to-code')); } finally { rmSync(home, { recursive: true, force: true }); }
  assert.equal(dataDirectory({ RMHTC_DATA_DIR: '/tmp/rmhtc-test' }), '/tmp/rmhtc-test');
  assert.throws(() => dataDirectory({ RMHTC_DATA_DIR: './relative' }), /absolute/);
  assert.throws(() => dataDirectory({ RMHTC_DATA_DIR: '' }), /absolute/);
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-data-'));
  try {
    const first = openDataDirectory(root);
    try { assert.throws(() => openDataDirectory(root), /already in use/); }
    finally { first.close(); first.close(); }
    const second = openDataDirectory(root); second.close();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('versioned migrations preserve existing data and roll back failed schema and version together', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-migration-'));
  const path = join(root, 'app.db');
  const db = new Database(path);
  try {
    db.exec("CREATE TABLE prior_data(value TEXT); INSERT INTO prior_data VALUES ('keep this exact value')");
    migrate(db, migrations.slice(0, 1));
    assert.equal(db.pragma('user_version', { simple: true }), 1);
    db.exec("INSERT INTO spaces VALUES ('old-space','preserved space',17)");
    migrate(db);
    assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
    assert.deepEqual(db.prepare('SELECT * FROM spaces').all(), [{ id: 'old-space', name: 'preserved space', created_at: 17 }]);
    assert.deepEqual(db.prepare('SELECT * FROM agent_events').all(), []);
    assert.throws(() => migrate(db, [...migrations, "CREATE TABLE partial(value TEXT); INSERT INTO missing VALUES (1)"]), /migration \d+ failed.*preserved/);
    assert.equal(db.pragma('user_version', { simple: true }), migrations.length);
    assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE name='partial'").get(), undefined);
    assert.deepEqual(db.prepare('SELECT * FROM prior_data').all(), [{ value: 'keep this exact value' }]);
    migrate(db, [...migrations, 'CREATE INDEX space_names ON spaces(name)']);
    assert.equal(db.pragma('user_version', { simple: true }), migrations.length + 1);
    assert.deepEqual(db.prepare('SELECT * FROM prior_data').all(), [{ value: 'keep this exact value' }]);
  } finally { db.close(); }
  try {
    const before = readFileSync(path);
    assert.throws(() => openDatabase(path), /newer application/);
    assert.deepEqual(readFileSync(path), before);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('malformed databases and linked data files fail without replacement and release the startup lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-invalid-data-'));
  try {
    const bytes = Buffer.from('this is valuable non-sqlite test data');
    writeFileSync(join(root, 'app.db'), bytes);
    assert.throws(() => openDataDirectory(root), /not a database/);
    assert.deepEqual(readFileSync(join(root, 'app.db')), bytes);
    rmSync(join(root, 'app.db'));
    const data = openDataDirectory(root); data.close();
    rmSync(join(root, 'app.db'));
    writeFileSync(join(root, 'outside'), 'do not touch');
    symlinkSync(join(root, 'outside'), join(root, 'app.db'));
    assert.throws(() => openDataDirectory(root), /not links/);
    assert.equal(readFileSync(join(root, 'outside'), 'utf8'), 'do not touch');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('startup drops expired saved responses and merges earlier finished runs, but leaves the run it interrupts untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-startup-'));
  const [space, session, finished, unfinished] = Array.from({ length: 4 }, () => randomUUID()) as [string, string, string, string];
  try {
    const first = openDataDirectory(root);
    first.db.prepare('INSERT INTO spaces VALUES (?,?,?)').run(space, 'Space', 1);
    first.db.prepare('INSERT INTO requirements(space_id,value) VALUES (?,?)').run(space, '{"rows":[]}');
    first.db.prepare('INSERT INTO routes(space_id) VALUES (?)').run(space);
    first.db.prepare("INSERT INTO sessions(space_id,id,scope,title) VALUES (?,?,'intake','')").run(space, session);
    seedRun(first.db, space, session, finished, 'succeeded', streamedReply(finished, 50));
    const sibling = randomUUID();
    first.db.prepare("INSERT INTO sessions(space_id,id,scope,title) VALUES (?,?,'route','')").run(space, sibling);
    seedRun(first.db, space, sibling, unfinished, 'running', streamedReply(unfinished, 50, 'running'));
    const week = 7 * 24 * 60 * 60 * 1000;
    first.db.prepare('INSERT INTO requests VALUES (?,?,?,?)').run('stale', 'f', '{}', Date.now() - week - 60_000);
    first.db.prepare('INSERT INTO requests VALUES (?,?,?,?)').run('recent', 'f', '{}', Date.now() - week + 60_000);
    const originalRows = (first.db.prepare('SELECT COUNT(*) FROM agent_events WHERE run_id=?').pluck().get(unfinished)) as number;
    first.close();

    const second = openDataDirectory(root);
    try {
      assert.deepEqual(second.db.prepare('SELECT key FROM requests ORDER BY key').pluck().all(), ['recent']);
      assert.ok((second.db.prepare('SELECT COUNT(*) FROM agent_events WHERE run_id=?').pluck().get(finished) as number) < 20, 'about 160 rows became a few milestones and one row per part');
      assert.equal(second.db.prepare('SELECT COUNT(*) FROM agent_events WHERE run_id=?').pluck().get(unfinished), originalRows + 1, 'only the restart marker was added');
      assert.equal(second.db.prepare('SELECT state FROM runs WHERE id=?').pluck().get(unfinished), 'interrupted');
    } finally { second.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// The default folder was ~/.teach-me-coding before the rename. Every case uses a temporary home, never the real one.
function withHome(run: (home: string, oldPath: string, newPath: string, warnings: string[]) => void) {
  const home = mkdtempSync(join(tmpdir(), 'rmhtc-home-'));
  try { run(home, join(home, '.teach-me-coding'), join(home, '.remind-me-how-to-code'), []); }
  finally { chmodSync(home, 0o700); rmSync(home, { recursive: true, force: true }); }
}

test('the old default data folder is moved with one rename when the new one does not exist', () => withHome((home, oldPath, newPath, warnings) => {
  const old = openDataDirectory(oldPath);
  old.db.prepare("INSERT INTO spaces VALUES ('kept','kept space',1)").run();
  old.close();
  writeFileSync(join(oldPath, 'credentials.json'), '{"synthetic":true}');
  assert.equal(prepareDataDirectory({}, { home, warn: (line) => warnings.push(line) }), newPath);
  assert.equal(existsSync(oldPath), false);
  assert.equal(readFileSync(join(newPath, 'credentials.json'), 'utf8'), '{"synthetic":true}');
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.includes(oldPath) && warnings[0]!.includes(newPath));
  const moved = openDataDirectory(newPath);
  try { assert.deepEqual(moved.db.prepare('SELECT name FROM spaces').all(), [{ name: 'kept space' }]); } finally { moved.close(); }
}));

test('nothing is moved when there is no old folder, when both exist, or when a data directory variable is set', () => {
  withHome((home, oldPath, newPath, warnings) => {
    assert.equal(prepareDataDirectory({}, { home, warn: (line) => warnings.push(line) }), newPath);
    assert.deepEqual(warnings, []);
    assert.equal(existsSync(newPath), false);
  });
  withHome((home, oldPath, newPath, warnings) => {
    mkdirSync(oldPath); mkdirSync(newPath);
    writeFileSync(join(oldPath, 'marker'), 'old'); writeFileSync(join(newPath, 'marker'), 'new');
    assert.equal(prepareDataDirectory({}, { home, warn: (line) => warnings.push(line) }), newPath);
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]!.includes(oldPath) && warnings[0]!.includes(newPath) && /untouched/.test(warnings[0]!));
    assert.equal(readFileSync(join(oldPath, 'marker'), 'utf8'), 'old');
    assert.equal(readFileSync(join(newPath, 'marker'), 'utf8'), 'new');
  });
  withHome((home, oldPath, newPath, warnings) => {
    mkdirSync(oldPath);
    const configured = join(home, 'chosen');
    assert.equal(prepareDataDirectory({ RMHTC_DATA_DIR: configured }, { home, warn: (line) => warnings.push(line) }), configured);
    assert.deepEqual(warnings, []);
    assert.equal(existsSync(oldPath), true);
    assert.equal(existsSync(newPath), false);
  });
});

test('an old folder used by a running instance is not moved', () => withHome((home, oldPath, newPath, warnings) => {
  const running = openDataDirectory(oldPath);
  try {
    assert.throws(() => prepareDataDirectory({}, { home, warn: (line) => warnings.push(line) }), /Data directory is already in use/);
    assert.equal(existsSync(oldPath), true);
    assert.equal(existsSync(newPath), false);
    assert.deepEqual(warnings, []);
  } finally { running.close(); }
}));

test('when the rename fails the old folder keeps being used and both paths are named', { skip: process.getuid?.() === 0 }, () => withHome((home, oldPath, newPath, warnings) => {
  mkdirSync(oldPath);
  writeFileSync(join(oldPath, 'marker'), 'old');
  chmodSync(home, 0o500); // the folder entry cannot be renamed inside a read-only parent
  assert.equal(prepareDataDirectory({}, { home, warn: (line) => warnings.push(line) }), oldPath);
  chmodSync(home, 0o700);
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0]!.includes(oldPath) && warnings[0]!.includes(newPath));
  assert.equal(readFileSync(join(oldPath, 'marker'), 'utf8'), 'old');
  assert.equal(existsSync(newPath), false);
}));

test('resolving the data directory never moves anything and finds the old folder until the server has moved it', () => {
  withHome((home, oldPath, newPath) => {
    mkdirSync(oldPath);
    assert.equal(dataDirectory({}, home), oldPath);
    assert.equal(existsSync(oldPath), true);
    assert.equal(existsSync(newPath), false);
    mkdirSync(newPath);
    assert.equal(dataDirectory({}, home), newPath);
    assert.equal(dataDirectory({ RMHTC_DATA_DIR: join(home, 'chosen') }, home), join(home, 'chosen'));
    assert.throws(() => dataDirectory({ RMHTC_DATA_DIR: 'relative' }, home), /absolute/);
  });
});

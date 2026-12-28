import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Library } from './library.js';

test('startup removes only transient files, never uploaded documents', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-library-transient-'));
  let library = new Library(root);
  try {
    const saved = await library.upload(randomUUID(), 'permanent.md', new Response('keep this').body, new AbortController().signal);
    await library.close();
    const orphan = join(root, 'bash-output', `run-${randomUUID()}`); mkdirSync(orphan); writeFileSync(join(orphan, 'log'), 'transient');
    const partial = join(library.directory, `.upload-${randomUUID()}-ABC123`); mkdirSync(partial); writeFileSync(join(partial, 'source'), 'partial');
    library = new Library(root);
    assert.equal(existsSync(orphan), false); assert.equal(existsSync(partial), false);
    assert.deepEqual(readdirSync(join(root, 'bash-output')), []);
    assert.equal(readFileSync(library.get(saved.id).path, 'utf8'), 'keep this');
  } finally { await library.close(); rmSync(root, { recursive: true, force: true }); }
});


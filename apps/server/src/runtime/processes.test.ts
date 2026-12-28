import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { descendants, stopProcessTree } from './processes.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test('stopping a process tree never lets the shell run its next command after the foreground child dies', { skip: process.platform === 'win32' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'tmc-stop-tree-'));
  const shell = spawn('bash', ['-c', 'sleep 30; touch next-command-ran'], { cwd: root, detached: true, stdio: 'ignore' });
  const pid = shell.pid!;
  try {
    for (let tries = 0; descendants(pid).length < 2; tries++) { assert.ok(tries < 200, 'the shell did not start its child'); await wait(10); }
    // A host that is not scheduled for a while between two signals (a busy CI runner): signalling processes one at a time
    // kills `sleep`, and the shell, still alive, starts the next command before its own signal arrives.
    const kill = process.kill.bind(process);
    mock.method(process, 'kill', (target: number, signal?: string | number) => {
      const result = kill(target, signal as NodeJS.Signals);
      if (signal === 'SIGTERM') for (const end = Date.now() + 150; Date.now() < end;);
      return result;
    });
    await stopProcessTree(pid);
    mock.restoreAll();
    await wait(300);
    assert.equal(existsSync(join(root, 'next-command-ran')), false);
    assert.deepEqual(descendants(pid).filter((candidate) => candidate !== pid), []);
  } finally {
    mock.restoreAll();
    try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ }
    rmSync(root, { recursive: true, force: true });
  }
});

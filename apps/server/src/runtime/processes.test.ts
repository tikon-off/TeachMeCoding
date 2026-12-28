import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import { createBashOperations } from './bash.js';
import { runCommand } from './commands.js';
import { descendants, groupMembers, stopProcesses, stopProcessTree } from './processes.js';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(what: string, check: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !check(); await wait(10)) assert.ok(Date.now() < end, `timed out waiting for ${what}`);
}
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const skipWindows = { skip: process.platform === 'win32' && 'POSIX signals' };

/** A fresh folder, and a way to start commands in it that is always cleaned up (whole process group). */
function scene() {
  const root = mkdtempSync(join(tmpdir(), 'tmc-stop-tree-'));
  const started: ChildProcess[] = [];
  return {
    root,
    marker: (name: string) => existsSync(join(root, name)),
    shell: (script: string, ...flags: string[]) => {
      const child = spawn('bash', ['--noprofile', '--norc', ...flags, ...(flags.includes('-i') ? [] : ['-c', script])], { cwd: root, detached: true, stdio: [flags.includes('-i') ? 'pipe' : 'ignore', 'ignore', 'ignore'] });
      if (flags.includes('-i')) child.stdin!.write(`${script}\n`);
      started.push(child);
      return child;
    },
    cleanup: () => {
      mock.restoreAll();
      for (const child of started) try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* already gone */ }
      rmSync(root, { recursive: true, force: true });
    },
  };
}
/** The host is not scheduled for `ms` after each of these signals (a busy CI runner). */
function descheduleAfter(ms: number, ...signals: string[]) {
  const kill = process.kill.bind(process);
  mock.method(process, 'kill', (target: number, signal?: string | number) => {
    const result = kill(target, signal as NodeJS.Signals);
    if (typeof signal === 'string' && signals.includes(signal)) for (const end = Date.now() + ms; Date.now() < end;);
    return result;
  });
}
const started = (pid: number, count = 2) => until('the shell to start its child', () => descendants(pid).length >= count);
const gone = (pid: number) => until(`process ${pid} to be gone`, () => !alive(pid));

test('a stop freezes the tree first: the shell cannot run its next command after its foreground child dies', skipWindows, async () => {
  const s = scene();
  try {
    const shell = s.shell('sleep 30; touch next-command-ran'), pid = shell.pid!;
    await started(pid);
    descheduleAfter(150, 'SIGTERM', 'SIGKILL');
    await stopProcessTree(pid);
    mock.restoreAll();
    await wait(300);
    assert.equal(s.marker('next-command-ran'), false);
    assert.deepEqual(descendants(pid).filter((candidate) => alive(candidate) && candidate !== pid), []);
  } finally { s.cleanup(); }
});

test('the freeze itself is what protects, not the order of the signals: the child is killed first and the shell does not continue', skipWindows, async () => {
  const s = scene();
  try {
    const shell = s.shell('sleep 30; touch next-command-ran'), pid = shell.pid!;
    await started(pid);
    const [, child] = descendants(pid) as [number, number];
    descheduleAfter(150, 'SIGTERM', 'SIGKILL');
    await stopProcesses([child, pid]);
    mock.restoreAll();
    await wait(300);
    assert.equal(s.marker('next-command-ran'), false);
  } finally { s.cleanup(); }
});

test('an enforcement stop gives a shell that traps TERM no chance to start its next command', skipWindows, async () => {
  const s = scene();
  try {
    const pid = s.shell("trap 'echo TERM' TERM; sleep 30; touch escaped").pid!;
    await started(pid);
    await stopProcessTree(pid);
    await wait(300);
    assert.equal(s.marker('escaped'), false);
    await gone(pid);
  } finally { s.cleanup(); }
});

test('a stop with grace lets the programs shut down on TERM, but the learner\'s shell cannot start the next command', skipWindows, async () => {
  const s = scene();
  try {
    // An interactive shell reading the line, as in the terminal panel; the nested bash cleans up when it is told to stop.
    const typed = `bash -c "trap 'touch cleaned; exit' TERM; sleep 30 & wait"; touch escaped`;
    const pid = s.shell(typed, '-i').pid!;
    await started(pid, 3);
    await stopProcessTree(pid, { grace: 1000 });
    await wait(300);
    assert.equal(s.marker('cleaned'), true, 'the program under the shell got its TERM and time to clean up');
    assert.equal(s.marker('escaped'), false);
    await gone(pid);
    assert.deepEqual(groupMembers(pid), []);
  } finally { s.cleanup(); }
});

test('a stop with grace also holds when the learner\'s own shell traps TERM', skipWindows, async () => {
  const s = scene();
  try {
    const pid = s.shell("trap 'echo TERM' TERM; sleep 30; touch escaped", '-i').pid!;
    await started(pid);
    await stopProcessTree(pid, { grace: 100 });
    await wait(300);
    assert.equal(s.marker('escaped'), false);
    await gone(pid);
  } finally { s.cleanup(); }
});

test('processes forked between the listing and the freeze are found by listing again', skipWindows, async () => {
  const s = scene();
  try {
    const pid = s.shell('while :; do sleep 30 & sleep 0.005; done').pid!;
    await started(pid);
    // 100 ms pass before the first signal reaches the shell, which keeps forking meanwhile.
    const kill = process.kill.bind(process); let first = true;
    mock.method(process, 'kill', (target: number, signal?: string | number) => {
      if (signal === 'SIGSTOP' && first) { first = false; for (const end = Date.now() + 100; Date.now() < end;); }
      return kill(target, signal as NodeJS.Signals);
    });
    await stopProcessTree(pid);
    mock.restoreAll();
    await until('the whole group to be gone', () => groupMembers(pid).length === 0);
  } finally { s.cleanup(); }
});

test('an error on one process (EPERM for another user\'s process) never leaves the others frozen', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a non-root POSIX user' }, async () => {
  const s = scene();
  try {
    const pid = s.shell('sleep 30').pid!;
    await started(pid, 1);
    // pid 1 belongs to root: it can be neither frozen nor killed by this user.
    await assert.rejects(stopProcesses([pid, 1]), { code: 'EPERM' });
    await gone(pid);
  } finally { s.cleanup(); }
});

test('a stop after the root exited still reaches what is left of its process group', skipWindows, async () => {
  const s = scene();
  try {
    const shell = s.shell('sleep 31 & sleep 32 & printf done'), pid = shell.pid!;
    await new Promise((resolve) => shell.once('exit', resolve));
    await until('the background jobs to be listed', () => groupMembers(pid).length >= 2);
    await stopProcessTree(pid, { exited: true });
    await until('the group to be gone', () => groupMembers(pid).length === 0);
  } finally { s.cleanup(); }
});

test('Agent Bash aborted while its shell traps TERM does not run the next command', skipWindows, async () => {
  const s = scene();
  try {
    const controller = new AbortController();
    const running = createBashOperations().exec("trap 'echo TERM' TERM; touch started; sleep 30; touch escaped", s.root, { onData() {}, signal: controller.signal, timeout: undefined });
    const settled = assert.rejects(running, /aborted/);
    await until('the command to start', () => s.marker('started'));
    controller.abort();
    await settled;
    await wait(300);
    assert.equal(s.marker('escaped'), false);
  } finally { s.cleanup(); }
});

test('an approved command that times out while its shell traps TERM does not run the next command', skipWindows, async () => {
  const s = scene();
  try {
    const result = await runCommand("trap 'echo TERM' TERM; sleep 30; touch escaped", s.root, new AbortController().signal, { milliseconds: 500, outputBytes: 1024 });
    assert.equal(result.status, 'timed-out');
    await wait(300);
    assert.equal(s.marker('escaped'), false);
  } finally { s.cleanup(); }
});

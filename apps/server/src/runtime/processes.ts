import { execFileSync } from 'node:child_process';

// Local execution is not a sandbox. Reap the process trees we start, including
// shell jobs with their own process groups. No machine-wide process matching.
//
// A stop freezes first. A shell that is still running when its foreground child dies goes on
// to the next command of its script (`sleep 30; touch x`), and signalling processes one at a
// time leaves that window open for as long as this process is not scheduled between two
// signals, or for as long as the shell takes to handle a TERM it traps. A frozen process cannot
// run, fork or react to anything, so the tree is frozen, listed again until no new process
// appears (frozen processes cannot fork), and only then signalled.
//
// Known limits: a process that left the tree by `setsid` or a double fork is not found, and after
// the root has exited only its process group (and what those members started) can be found, so a
// job that `set -m` moved into its own group and whose parent is gone is not.

type Row = { pid: number; ppid: number; pgid: number };

function table(): Row[] {
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,pgid='], { encoding: 'utf8' }).trim().split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
    .flatMap(([pid, ppid, pgid]) => pid && pgid !== undefined ? [{ pid, ppid: ppid ?? 0, pgid }] : []);
}
/** The root and everything started under it, in the order found (parents before children). */
export function descendants(root: number): number[] {
  const rows = table(), found = new Set([root]);
  for (let changed = true; changed;) {
    changed = false;
    for (const { pid, ppid } of rows) if (ppid && found.has(ppid) && !found.has(pid)) { found.add(pid); changed = true; }
  }
  return [...found];
}
export function groupMembers(group: number): number[] {
  return table().flatMap(({ pid, pgid }) => pgid === group ? [pid] : []);
}
/** What a stop has to reach: the root (while it is alive), its process group, and everything those started. */
export function tree(root: number, exited = false): number[] {
  const rows = table(), found = new Set<number>(exited ? [] : [root]);
  for (const { pid, pgid } of rows) if (pgid === root) found.add(pid);
  for (let changed = true; changed;) {
    changed = false;
    for (const { pid, ppid } of rows) if (ppid && found.has(ppid) && !found.has(pid)) { found.add(pid); changed = true; }
  }
  return [...found];
}
export type StopOptions = {
  /** The root has already exited: only what is left of its process group is stopped. */
  exited?: boolean;
  /**
   * Milliseconds the programs under the root get to shut down after a TERM; without it they are killed at once.
   * The root itself, the learner's shell, stays frozen during the grace so that it cannot start the next command
   * of the line it was running, and is killed with the rest afterwards.
   */
  grace?: number;
};
const maxRounds = 20;

/**
 * Stops what `list` finds. A failure to signal one process (EPERM for a process of another user, a reused pid)
 * never leaves the others frozen: every process that was frozen is killed and continued at the end, and the first
 * such failure is reported afterwards.
 */
async function stopListed(list: () => number[], { grace = 0, shell }: { grace?: number; shell?: number } = {}) {
  const frozen = new Set<number>();
  let failure: unknown;
  const send = (pids: Iterable<number>, signal: NodeJS.Signals) => {
    for (const pid of pids) {
      try { process.kill(pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') failure ??= error; }
    }
  };
  const freeze = () => {
    for (let round = 0; round < maxRounds; round++) {
      const fresh = list().filter((pid) => !frozen.has(pid));
      if (!fresh.length) return;
      for (const pid of fresh) frozen.add(pid);
      send(fresh, 'SIGSTOP');
    }
  };
  try {
    freeze();
    if (grace > 0) {
      const programs = [...frozen].filter((pid) => pid !== shell);
      send(programs, 'SIGTERM'); send(programs, 'SIGCONT');
      for (const pid of programs) frozen.delete(pid);
      await new Promise((resolve) => setTimeout(resolve, grace));
      freeze();
    }
  } catch (error) {
    failure ??= error;
  } finally {
    send(frozen, 'SIGKILL'); send(frozen, 'SIGCONT');
  }
  if (failure) throw failure;
}

/** Stops the given processes (in any order, no relisting). */
export const stopProcesses = (pids: number[], options: { grace?: number } = {}) => pids.length ? stopListed(() => pids, options) : Promise.resolve();

export async function stopProcessTree(root: number, { exited = false, grace = 0 }: StopOptions = {}) {
  try {
    await stopListed(() => tree(root, exited), { grace, shell: exited ? undefined : root });
  } catch (error) {
    // Discovery failures must reject the operation, not escape an abort/exit
    // event handler or leave its direct child running indefinitely.
    try { process.kill(root, 'SIGKILL'); } catch { /* already gone */ }
    throw error;
  }
}

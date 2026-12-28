import { execFileSync } from 'node:child_process';
import { log } from '../logging/logger.js';

// Local execution is not a sandbox. Reap the process trees we start, including
// shell jobs with their own process groups. No machine-wide process matching.
//
// A stop freezes first. A shell that is still running when its foreground child dies goes on
// to the next command of its script (`sleep 30; touch x`), and signalling processes one at a
// time leaves that window open for as long as this process is not scheduled between two
// signals, or for as long as the shell takes to handle a TERM it traps. A frozen process cannot
// run, fork or react to anything, so the tree is frozen and listed again until no new process
// appears (frozen processes cannot fork). Then the programs under the root get a TERM and a short
// grace while the root shell stays frozen; afterwards the tree is frozen and listed once more
// (including the process groups seen the first time) and killed while frozen.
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
/**
 * What a stop has to reach: the root (while it is alive), its process group, and everything those started.
 * `groups` collects the groups led by a process of the tree (the jobs of a shell) and, when it is given, their members are
 * reached too on later calls, even after their leader has exited and left them without a parent in the tree.
 */
export function tree(root: number, exited = false, groups?: Set<number>): number[] {
  const rows = table(), found = new Set<number>(exited ? [] : [root]);
  for (const { pid, pgid } of rows) if (pgid === root || groups?.has(pgid)) found.add(pid);
  for (let changed = true; changed;) {
    changed = false;
    for (const { pid, ppid } of rows) if (ppid && found.has(ppid) && !found.has(pid)) { found.add(pid); changed = true; }
  }
  // Only a group led by a process of the tree: a child that shares the server's own group must never bring the server along.
  if (groups) for (const { pid, pgid } of rows) if (found.has(pid) && pgid === pid) groups.add(pgid);
  return [...found];
}

/** The state letters of the given processes: absent from the result means gone. */
function states(pids: number[]): Map<number, string> {
  let output = '';
  try { output = execFileSync('/bin/ps', ['-o', 'pid=,stat=', '-p', pids.join(',')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
  catch { /* ps exits 1 when none of them exists any more */ }
  return new Map(output.trim().split('\n').flatMap((line) => { const [pid, stat] = line.trim().split(/\s+/); return pid && stat ? [[Number(pid), stat] as const] : []; }));
}
/**
 * Waits until none of the processes can be signalled any more, at most `bound` ms. A killed process whose parent is gone
 * is only removed once init reaps it, and a caller that checks right after a stop must not see it. A zombie that nobody
 * reaps for 300 ms counts as gone (its parent is outside the tree). Returns the pids still present.
 */
export async function waitUntilGone(pids: number[], bound = 1000): Promise<number[]> {
  const zombieSince = new Map<number, number>(), start = Date.now();
  for (let pending = pids; ; await new Promise((resolve) => setTimeout(resolve, 5))) {
    const present = states(pending), now = Date.now();
    pending = [...present].filter(([pid, stat]) => {
      if (!stat.startsWith('Z')) return true;
      zombieSince.set(pid, zombieSince.get(pid) ?? now);
      return now - zombieSince.get(pid)! < 300;
    }).map(([pid]) => pid);
    if (!pending.length || now - start >= bound) return pending;
  }
}
export type StopOptions = {
  /** The root has already exited: only what is left of its process group is stopped. */
  exited?: boolean;
  /**
   * Milliseconds the programs under the root get to shut down after a TERM (`stopGraceMs` by default); 0 kills them at once.
   * The root itself, the shell that was running the line, stays frozen during the grace so that it cannot start the next
   * command, and is killed with the rest afterwards. A script started under the root that traps TERM is a program, not
   * the root, and may still run its next command within the grace.
   */
  grace?: number;
};
const maxRounds = 20;
/** How long the programs of a stopped tree get to shut down after a TERM (100 ms), for every kind of stop. */
export const stopGraceMs = 100;

/**
 * Stops what `list` finds. A failure to signal one process (EPERM for a process of another user, a reused pid)
 * never leaves the others frozen: every process that was frozen is killed and continued at the end, and the first
 * such failure is reported afterwards.
 */
async function stopListed(list: () => number[], { grace = 0, shell }: { grace?: number; shell?: number } = {}) {
  const frozen = new Set<number>(), touched = new Set<number>();
  let failure: unknown;
  /** Signals each process; the ones that could not be signalled (other than already gone) are returned. */
  const send = (pids: Iterable<number>, signal: NodeJS.Signals) => {
    const refused = new Set<number>();
    for (const pid of pids) {
      try { process.kill(pid, signal); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') { failure ??= error; refused.add(pid); } }
    }
    return refused;
  };
  const freeze = () => {
    for (let round = 0; round < maxRounds; round++) {
      const fresh = list().filter((pid) => !frozen.has(pid));
      if (!fresh.length) return;
      for (const pid of fresh) { frozen.add(pid); touched.add(pid); }
      send(fresh, 'SIGSTOP');
    }
  };
  try {
    freeze();
    if (grace > 0) {
      const programs = [...frozen].filter((pid) => pid !== shell);
      if (programs.length) {
        send(programs, 'SIGTERM'); send(programs, 'SIGCONT');
        for (const pid of programs) frozen.delete(pid);
        await new Promise((resolve) => setTimeout(resolve, grace));
        freeze();
      }
    }
  } catch (error) {
    failure ??= error;
  } finally {
    // Also what was released for the grace, if the listing after it failed: it must not be left running.
    for (const pid of send(failure ? touched : frozen, 'SIGKILL')) touched.delete(pid);
    send(frozen, 'SIGCONT');
  }
  // Resolve only once the killed processes are gone, so that whoever stopped them can rely on it.
  const remaining = await waitUntilGone([...touched]);
  if (remaining.length) log.warn('Some stopped processes were still present after one second.');
  if (failure) throw failure;
}

/** Stops the given processes (in any order, no relisting). */
export const stopProcesses = (pids: number[], options: { grace?: number } = {}) => pids.length ? stopListed(() => pids, options) : Promise.resolve();

export async function stopProcessTree(root: number, { exited = false, grace = stopGraceMs }: StopOptions = {}) {
  try {
    const groups = grace > 0 ? new Set<number>() : undefined;
    await stopListed(() => tree(root, exited, groups), { grace, shell: exited ? undefined : root });
  } catch (error) {
    // Discovery failures must reject the operation, not escape an abort/exit
    // event handler or leave its direct child running indefinitely.
    try { process.kill(root, 'SIGKILL'); } catch { /* already gone */ }
    throw error;
  }
}

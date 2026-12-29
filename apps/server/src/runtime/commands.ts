import { spawn } from 'node:child_process';
import type { CommandResult } from '@remind-me-how-to-code/contracts';
import { bashShell } from './shell.js';
import { stopProcessTree } from './processes.js';

export const executionLimits = { milliseconds: 30_000, outputBytes: 256 * 1024 };
/** Commands the learner approved for the Agent: long builds and installs are normal, and a long log is kept (its tail) rather than killed. */
export const agentCommandLimits = { milliseconds: 10 * 60_000, outputBytes: 256 * 1024, overflow: 'tail' as const };
interface Limits { milliseconds: number; outputBytes: number; /** `kill` (default) stops the process at the limit; `tail` keeps only the last `outputBytes`. */ overflow?: 'kill' | 'tail' }
// Dropping bytes at the front can cut a UTF-8 sequence; skip its continuation bytes.
const tailOf = (buffer: Buffer, limit: number) => {
  if (buffer.length <= limit) return buffer;
  let start = buffer.length - limit;
  while (start < buffer.length && (buffer[start]! & 0xc0) === 0x80) start++;
  return buffer.subarray(start);
};

/** Finite local commands, distinct from an interactive PTY. No startup scripts. */
export async function runCommand(command: string, cwd: string, signal: AbortSignal, limits: Limits = executionLimits): Promise<CommandResult> {
  if (signal.aborted) return { status: 'cancelled', output: '', exitCode: null, signal: null };
  let shell: ReturnType<typeof bashShell>;
  try { shell = bashShell(); }
  catch { return { status: 'unavailable', output: '', exitCode: null, signal: null, error: { code: 'LOCAL_EXECUTION_UNAVAILABLE' } }; }
  return new Promise((resolve, reject) => {
    const child = spawn(shell.file, [...shell.args, '-c', command], { cwd, env: shell.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output: Buffer = Buffer.alloc(0), stdout: Buffer = Buffer.alloc(0), stderr: Buffer = Buffer.alloc(0), status: CommandResult['status'] | undefined, cleanup: Promise<void> | undefined;
    let error: CommandResult['error'];
    const stop = (reason: CommandResult['status']) => {
      if (status) return;
      status = reason;
      if (child.pid) {
        cleanup = stopProcessTree(child.pid);
        void cleanup.catch(() => {}); // Await and report it when stdio closes.
      }
    };
    const abort = () => stop('cancelled');
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const timer = setTimeout(() => stop('timed-out'), limits.milliseconds);
    let truncated = false;
    const data = (value: Buffer, channel: 'stdout' | 'stderr') => {
      if (limits.overflow === 'tail') {
        // Ring buffer: only the newest bytes of each stream survive, the process keeps running.
        output = Buffer.concat([output, value]); stdout = channel === 'stdout' ? Buffer.concat([stdout, value]) : stdout; stderr = channel === 'stderr' ? Buffer.concat([stderr, value]) : stderr;
        // Note it before trimming: a trim leaves at most the limit, and the stream may end right after it.
        if (output.length > limits.outputBytes) truncated = true;
        if (output.length > limits.outputBytes * 2 || stdout.length > limits.outputBytes * 2 || stderr.length > limits.outputBytes * 2) {
          // Trim lazily so a fast writer does not copy on every chunk.
          output = tailOf(output, limits.outputBytes); stdout = tailOf(stdout, limits.outputBytes); stderr = tailOf(stderr, limits.outputBytes);
        }
        return;
      }
      const remaining = limits.outputBytes - output.length;
      const chunk = value.subarray(0, remaining);
      output = Buffer.concat([output, chunk]);
      if (channel === 'stdout') stdout = Buffer.concat([stdout, chunk]); else stderr = Buffer.concat([stderr, chunk]);
      if (value.length > remaining) stop('output-limit');
    };
    child.stdout.on('data', (v: Buffer) => data(v, 'stdout')); child.stderr.on('data', (v: Buffer) => data(v, 'stderr'));
    child.on('error', () => { status = signal.aborted ? 'cancelled' : 'unavailable'; if (!signal.aborted) error = { code: 'LOCAL_EXECUTION_UNAVAILABLE' }; });
    // Kill remaining members of the detached process group even on normal
    // shell exit, so a background writer cannot outlive the operation.
    child.on('exit', () => {
      clearTimeout(timer);
      if (child.pid && !cleanup) { cleanup = stopProcessTree(child.pid, { exited: true }); void cleanup.catch(() => {}); }
    });
    child.on('close', (code, exitSignal) => {
      clearTimeout(timer); signal.removeEventListener('abort', abort);
      void (async () => {
        await cleanup;
        output = tailOf(output, limits.outputBytes); stdout = tailOf(stdout, limits.outputBytes); stderr = tailOf(stderr, limits.outputBytes);
        return { status: status ?? (code === 0 ? 'succeeded' : code === 127 ? 'unavailable' : 'failed'), output: output.toString('utf8'), stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'), exitCode: code, signal: exitSignal, ...(truncated ? { truncated } : {}), ...(error ? { error } : {}) } satisfies CommandResult;
      })().then(resolve, reject);
    });
  });
}

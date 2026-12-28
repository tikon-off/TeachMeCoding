// Diagnostic logger for unexpected server errors. It writes to stderr only.
// An error is described by its name, code and stack frames. Its message, its other properties
// and anything it wraps are never written, because they can carry credentials, request content
// or provider response bodies.
export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

const severity: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
const maxFrames = 12;
const maxCauses = 3;

export function parseLogLevel(value: string | undefined): LogLevel {
  if (value === undefined) return 'warn';
  if (Object.hasOwn(severity, value)) return value as LogLevel;
  throw new Error('RMHTC_LOG_LEVEL must be error, warn, info or debug.');
}

function safeName(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_$]{0,63}$/.test(value) ? value : 'Error';
}

function safeCode(value: unknown): string | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : undefined;
}

function identity(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'name=NonError';
  const code = safeCode((error as { code?: unknown }).code);
  return `name=${safeName((error as { name?: unknown }).name)}${code === undefined ? '' : ` code=${code}`}`;
}

// One V8 stack frame: "    at fn (path:line:col)", "    at path:line:col", "    at async fn (path:line:col)",
// with "native", "<anonymous>" or "index N" allowed in place of a location. Nothing else is ever copied from a stack.
const bare = '(?:[^\\s()]+:\\d+:\\d+)';
const framed = '(?:[^()]+:\\d+:\\d+|native|<anonymous>|index \\d+)';
const frame = new RegExp(`^ {4}at (?:async )?(?:[^()]+ \\(${framed}\\)|${bare})$`);

function frames(error: unknown): string[] {
  // Only a real Error has a stack the runtime built; any other thrown value can carry a forged stack string.
  if (!(error instanceof Error) || typeof error.stack !== 'string') return [];
  const { stack, message } = error;
  const text = typeof message === 'string' ? message : '';
  // A message line can look like a frame, so lines found in the message are dropped as well.
  return stack.split('\n').filter((line) => frame.test(line) && !text.includes(line.trim())).slice(0, maxFrames);
}

export function describeError(error: unknown): string {
  const lines = [identity(error)];
  let cause = typeof error === 'object' && error !== null ? (error as { cause?: unknown }).cause : undefined;
  for (let depth = 0; cause !== undefined && depth < maxCauses; depth++) {
    lines[0] += ` cause(${identity(cause)})`;
    cause = typeof cause === 'object' && cause !== null ? (cause as { cause?: unknown }).cause : undefined;
  }
  return [...lines, ...frames(error)].join('\n');
}

export interface Logger {
  error(message: string, error?: unknown): void;
  warn(message: string, error?: unknown): void;
  info(message: string, error?: unknown): void;
  debug(message: string, error?: unknown): void;
}

// `message` must be a fixed string chosen by the caller, never text taken from an error or a request.
export function createLogger(level: LogLevel, write: (line: string) => void): Logger {
  const emit = (at: LogLevel) => (message: string, error?: unknown) => {
    if (severity[at] > severity[level]) return;
    try {
      write(`${new Date().toISOString()} ${at.toUpperCase()} ${message}${error === undefined ? '' : ` ${describeError(error)}`}\n`);
    } catch { /* Logging must never change the behavior of the code that reports a problem. */ }
  };
  return { error: emit('error'), warn: emit('warn'), info: emit('info'), debug: emit('debug') };
}

// A write to a stderr pipe whose reader has gone away fails later with an asynchronous EPIPE 'error' event.
// Without a listener that is an uncaught exception and stops the server, so the first log line installs one.
let guarded = false;
function toStderr(line: string): void {
  if (!guarded) { guarded = true; process.stderr.on('error', () => { /* Logging must not stop the server. */ }); }
  process.stderr.write(line);
}
let current = createLogger('warn', toStderr);

export function configureLogger(level: LogLevel, write: (line: string) => void = toStderr): void {
  current = createLogger(level, write);
}

export const log: Logger = {
  error: (message, error) => current.error(message, error),
  warn: (message, error) => current.warn(message, error),
  info: (message, error) => current.info(message, error),
  debug: (message, error) => current.debug(message, error),
};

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
  if (value in severity) return value as LogLevel;
  throw new Error('TMC_LOG_LEVEL must be error, warn, info or debug.');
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

function frames(error: unknown): string[] {
  const stack = typeof error === 'object' && error !== null ? (error as { stack?: unknown }).stack : undefined;
  if (typeof stack !== 'string') return [];
  // The first stack lines repeat the error message; drop them before keeping only call frames.
  const { name, message } = error as { name?: unknown; message?: unknown };
  const header = `${String(name)}: ${String(message)}`;
  const body = stack.startsWith(header) ? stack.slice(header.length) : stack;
  return body.split('\n').filter((line) => /^\s+at /.test(line)).slice(0, maxFrames);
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

let current = createLogger('warn', (line) => process.stderr.write(line));

export function configureLogger(level: LogLevel): void {
  current = createLogger(level, (line) => process.stderr.write(line));
}

export const log: Logger = {
  error: (message, error) => current.error(message, error),
  warn: (message, error) => current.warn(message, error),
  info: (message, error) => current.info(message, error),
  debug: (message, error) => current.debug(message, error),
};

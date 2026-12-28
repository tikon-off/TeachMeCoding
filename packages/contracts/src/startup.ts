import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// The variables were called TMC_* before the product was renamed. The old names are read for one more
// release and then removed together with this table; nothing else in the code base knows them.
const legacyNames = {
  RMHTC_DATA_DIR: 'TMC_DATA_DIR', RMHTC_WEB_PORT: 'TMC_WEB_PORT', RMHTC_PREVIEW_ORIGIN: 'TMC_PREVIEW_ORIGIN',
  RMHTC_AGENT_DEBUG_SNAPSHOTS: 'TMC_AGENT_DEBUG_SNAPSHOTS', RMHTC_LOG_LEVEL: 'TMC_LOG_LEVEL',
} as const;
const keys = ['RMHTC_DATA_DIR', 'PORT', 'RMHTC_WEB_PORT', 'RMHTC_PREVIEW_ORIGIN', 'RMHTC_AGENT_DEBUG_SNAPSHOTS', 'RMHTC_LOG_LEVEL'] as const;

function readSaved(path: string | URL): NodeJS.ProcessEnv {
  try { return parseEnv(readFileSync(path, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Startup .env file cannot be read.');
    return {};
  }
}

// Source and compiled modules have the same depth relative to the project root.
const defaultPath = new URL('../../../.env', import.meta.url);

export function startupEnvironment(environment: NodeJS.ProcessEnv = process.env, path: string | URL = defaultPath): NodeJS.ProcessEnv {
  const saved = readSaved(path);
  const resolved: NodeJS.ProcessEnv = {};
  const read = (key: string) => environment[key] ?? saved[key];
  for (const key of keys) {
    // A value under the new name wins wherever it is set; the old name only fills a gap.
    const value = read(key) ?? (key in legacyNames ? read(legacyNames[key as keyof typeof legacyNames]) : undefined);
    if (value !== undefined) resolved[key] = value;
  }
  // Scripts, not .env, choose development or production mode.
  if (environment.NODE_ENV !== undefined) resolved.NODE_ENV = environment.NODE_ENV;
  return resolved;
}

// One line per deprecated TMC_* variable that is set, in the process environment or in .env. Only the server
// prints these, so a development run reports each once.
export function legacyEnvironmentWarnings(environment: NodeJS.ProcessEnv = process.env, path: string | URL = defaultPath): string[] {
  const saved = readSaved(path);
  const read = (key: string) => environment[key] ?? saved[key];
  const lines: string[] = [];
  for (const [current, legacy] of Object.entries(legacyNames)) {
    if (read(legacy) === undefined) continue;
    lines.push(read(current) === undefined
      ? `${legacy} is deprecated and will stop working in the next release; rename it to ${current}.`
      : `${legacy} is ignored because ${current} is set; remove ${legacy}.`);
  }
  return lines;
}

// HOST (network mode) was removed. Only the server calls this, so a development run reports it once.
// A saved value other than loopback is reported; HOST in the process environment is ignored silently because shells set it.
export function removedHostWarning(path: string | URL = defaultPath): string | undefined {
  const host = readSaved(path).HOST;
  return host !== undefined && host !== '127.0.0.1'
    ? 'HOST in .env is no longer supported: the server listens only on 127.0.0.1. Remove it from .env; see docs/configuration.md for remote access.' : undefined;
}

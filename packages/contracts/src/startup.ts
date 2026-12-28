import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const keys = ['TMC_DATA_DIR', 'PORT', 'TMC_WEB_PORT', 'TMC_PREVIEW_ORIGIN', 'TMC_AGENT_DEBUG_SNAPSHOTS', 'TMC_LOG_LEVEL'] as const;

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
  for (const key of keys) {
    const value = environment[key] ?? saved[key];
    if (value !== undefined) resolved[key] = value;
  }
  // Scripts, not .env, choose development or production mode.
  if (environment.NODE_ENV !== undefined) resolved.NODE_ENV = environment.NODE_ENV;
  return resolved;
}

// HOST (network mode) was removed. Only the server calls this, so a development run reports it once.
// A saved value other than loopback is reported; HOST in the process environment is ignored silently because shells set it.
export function removedHostWarning(path: string | URL = defaultPath): string | undefined {
  const host = readSaved(path).HOST;
  return host !== undefined && host !== '127.0.0.1'
    ? 'HOST in .env is no longer supported: the server listens only on 127.0.0.1. Remove it from .env; see docs/configuration.md for remote access.' : undefined;
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { legacyEnvironmentWarnings, removedHostWarning, startupEnvironment } from '@remind-me-how-to-code/contracts/startup';
import { listenHost, serverConfig } from './server.js';

test('startup files load only the six startup options, without exporting credentials or choosing the runtime mode', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-startup-config-'));
  const path = join(root, '.env');
  const before = process.env.PORT;
  try {
    writeFileSync(path, [
      'RMHTC_DATA_DIR="/tmp/synthetic data #17"', 'HOST=0.0.0.0', 'PORT=4431 # API', 'RMHTC_WEB_PORT=5531',
      'RMHTC_PREVIEW_ORIGIN=http://127.0.0.1:54492', 'RMHTC_AGENT_DEBUG_SNAPSHOTS=1', 'RMHTC_LOG_LEVEL=debug',
      'NODE_ENV=development', 'OPENROUTER_API_KEY=synthetic-secret', 'OPENROUTER_MODEL=ignored/model',
      'BRAVE_API_KEY=synthetic-search-secret', 'VITE_SECRET=not-public', 'HTTPS_PROXY=http://ignored.test',
    ].join('\n'));
    assert.deepEqual(startupEnvironment({}, path), {
      RMHTC_DATA_DIR: '/tmp/synthetic data #17', PORT: '4431', RMHTC_WEB_PORT: '5531',
      RMHTC_PREVIEW_ORIGIN: 'http://127.0.0.1:54492', RMHTC_AGENT_DEBUG_SNAPSHOTS: '1', RMHTC_LOG_LEVEL: 'debug',
    });
    assert.equal(process.env.PORT, before);
    const environment = {
      RMHTC_DATA_DIR: '/tmp/override', HOST: '0.0.0.0', PORT: '4432', RMHTC_WEB_PORT: '5532',
      RMHTC_PREVIEW_ORIGIN: 'http://localhost:54493', RMHTC_AGENT_DEBUG_SNAPSHOTS: '0', NODE_ENV: 'production',
      OPENROUTER_API_KEY: 'synthetic-ambient-secret',
    };
    const original = { ...environment };
    assert.deepEqual(startupEnvironment(environment, path), {
      RMHTC_DATA_DIR: '/tmp/override', PORT: '4432', RMHTC_WEB_PORT: '5532',
      RMHTC_PREVIEW_ORIGIN: 'http://localhost:54493', RMHTC_AGENT_DEBUG_SNAPSHOTS: '0', RMHTC_LOG_LEVEL: 'debug', NODE_ENV: 'production',
    });
    assert.deepEqual(environment, original);
    assert.throws(() => serverConfig(startupEnvironment({ PORT: '' }, path)), /PORT must be an integer/);
    writeFileSync(path, 'RMHTC_DATA_DIR=${HOME}/data\n');
    assert.equal(startupEnvironment({}, path).RMHTC_DATA_DIR, '${HOME}/data');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the deprecated TMC_* names still work for one release and each use is reported once', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-startup-legacy-'));
  const path = join(root, '.env');
  try {
    writeFileSync(path, 'TMC_LOG_LEVEL=debug\nTMC_WEB_PORT=5531\nRMHTC_WEB_PORT=5532\n');
    // The old name fills a gap; the new name wins wherever it is set.
    assert.deepEqual(startupEnvironment({ TMC_DATA_DIR: '/tmp/old', TMC_PREVIEW_ORIGIN: 'http://localhost:1111', RMHTC_PREVIEW_ORIGIN: 'http://localhost:2222' }, path), {
      RMHTC_DATA_DIR: '/tmp/old', RMHTC_WEB_PORT: '5532', RMHTC_PREVIEW_ORIGIN: 'http://localhost:2222', RMHTC_LOG_LEVEL: 'debug',
    });
    assert.deepEqual(legacyEnvironmentWarnings({ TMC_DATA_DIR: '/tmp/old', TMC_PREVIEW_ORIGIN: 'http://localhost:1111', RMHTC_PREVIEW_ORIGIN: 'http://localhost:2222' }, path), [
      'TMC_DATA_DIR is deprecated and will stop working in the next release; rename it to RMHTC_DATA_DIR.',
      'TMC_WEB_PORT is ignored because RMHTC_WEB_PORT is set; remove TMC_WEB_PORT.',
      'TMC_PREVIEW_ORIGIN is ignored because RMHTC_PREVIEW_ORIGIN is set; remove TMC_PREVIEW_ORIGIN.',
      'TMC_LOG_LEVEL is deprecated and will stop working in the next release; rename it to RMHTC_LOG_LEVEL.',
    ]);
    assert.deepEqual(legacyEnvironmentWarnings({}, join(root, 'missing.env')), []);
    assert.deepEqual(legacyEnvironmentWarnings({ RMHTC_DATA_DIR: '/tmp/new' }, join(root, 'missing.env')), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a startup file is optional, but unreadable files fail without exposing their contents', () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-startup-file-'));
  try {
    assert.deepEqual(startupEnvironment({ PORT: '4311', NODE_ENV: 'development' }, join(root, 'missing.env')), { PORT: '4311', NODE_ENV: 'development' });
    assert.deepEqual(serverConfig(startupEnvironment({}, join(root, 'missing.env'))), { port: 4310, development: false });
    assert.throws(() => startupEnvironment({}, root), { message: 'Startup .env file cannot be read.' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the listen address is fixed to loopback and ports are validated', () => {
  assert.deepEqual(serverConfig({}), { port: 4310, development: false });
  // The removed HOST option is ignored, never honored.
  assert.deepEqual(serverConfig({ HOST: '0.0.0.0' }), { port: 4310, development: false });
  assert.deepEqual(serverConfig({ PORT: '4311', NODE_ENV: 'development' }), { port: 4311, development: true });
  for (const PORT of ['', '0', '-1', '65536', '4.2', '0x10', 'invalid']) {
    assert.throws(() => serverConfig({ PORT }), /PORT must be an integer/);
    assert.throws(() => serverConfig({ RMHTC_WEB_PORT: PORT }), /RMHTC_WEB_PORT must be an integer/);
  }
  assert.equal(serverConfig({ RMHTC_WEB_PORT: '15173' }).webPort, 15173);
});

test('preview origins are explicit canonical HTTP loopback origins', () => {
  assert.equal(serverConfig({ RMHTC_PREVIEW_ORIGIN: 'http://127.0.0.1:54492/' }).previewOrigin, 'http://127.0.0.1:54492');
  assert.equal(serverConfig({ RMHTC_PREVIEW_ORIGIN: 'http://localhost:5174' }).previewOrigin, 'http://localhost:5174');
  assert.equal(serverConfig({ RMHTC_PREVIEW_ORIGIN: 'http://localhost:80' }).previewOrigin, 'http://localhost');
  for (const RMHTC_PREVIEW_ORIGIN of ['', '*', 'null', 'https://localhost:54492', 'http://evil.test:54492', 'http://192.168.1.2:54492', 'http://127.0.0.1.evil.test:54492', 'http://user@localhost:54492', 'http://localhost:0', 'http://localhost:65536', 'http://localhost:54492/path', 'http://localhost:54492?x=1', 'http://localhost:54492#x', ' http://localhost:54492', 'http://localhost:54492\n', 'http://127.1:54492']) {
    assert.throws(() => serverConfig({ RMHTC_PREVIEW_ORIGIN }), /RMHTC_PREVIEW_ORIGIN/);
  }
});

test('a removed HOST option in .env is reported by the server unless it names loopback, and is never read', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-startup-host-'));
  const path = join(root, '.env');
  const warn = t.mock.method(console, 'warn', () => {});
  try {
    writeFileSync(path, 'HOST=0.0.0.0\nPORT=4431\n');
    assert.deepEqual(startupEnvironment({ HOST: '0.0.0.0' }, path), { PORT: '4431' });
    assert.equal(warn.mock.callCount(), 0, 'startupEnvironment is also called by Vite and must stay silent');
    assert.match(removedHostWarning(path) ?? '', /HOST in \.env is no longer supported.*127\.0\.0\.1/);
    writeFileSync(path, 'HOST=127.0.0.1\n');
    assert.equal(removedHostWarning(path), undefined);
    assert.equal(removedHostWarning(join(root, 'missing.env')), undefined);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

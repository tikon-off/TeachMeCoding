import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { createLogger, describeError, parseLogLevel } from './logger.js';

const credential = 'sk-synthetic-credential-0123456789';
const providerBody = '{"error":{"message":"synthetic provider body: quota exceeded for org-synthetic"}}';

function capture(level: Parameters<typeof createLogger>[0]) {
  const lines: string[] = [];
  return { lines, logger: createLogger(level, (line) => lines.push(line)) };
}

test('an error carrying a credential and a provider body is logged without either', () => {
  const failure = Object.assign(new Error(`Provider rejected key ${credential}: ${providerBody}`), {
    code: 'ERR_PROVIDER',
    responseBody: providerBody,
    headers: { authorization: `Bearer ${credential}` },
    request: { body: 'synthetic learner answer' },
  });
  const wrapped = new Error(`wrapper ${credential}`, { cause: failure });
  const { lines, logger } = capture('debug');
  logger.error('Unexpected API error.', wrapped);
  logger.error('Unexpected API error.', failure);
  const output = lines.join('');
  assert.match(output, /ERROR Unexpected API error\. name=Error cause\(name=Error code=ERR_PROVIDER\)\n\s+at /);
  assert.match(output, /name=Error code=ERR_PROVIDER\n\s+at /);
  for (const secret of [credential, 'synthetic provider body', 'org-synthetic', 'quota exceeded', 'synthetic learner answer', 'Bearer', 'Provider rejected']) {
    assert.equal(output.includes(secret), false, `${secret} must not be logged`);
  }
});

test('a multi-line message and a hostile name or code are not written', () => {
  const failure = Object.assign(new Error(`first\n    at secret (${credential})\nthird`), { name: `Bad name ${credential}`, code: `code ${credential}` });
  const description = describeError(failure);
  assert.equal(description.includes(credential), false);
  assert.match(description, /^name=Error\n/);
  assert.equal(describeError('plain string with ' + credential), 'name=NonError');
  assert.equal(describeError(undefined), 'name=NonError');
});

test('the level filters lines and defaults to warn', () => {
  const quiet = capture('warn');
  quiet.logger.info('Hidden.');
  quiet.logger.debug('Hidden.');
  quiet.logger.warn('Shown.');
  quiet.logger.error('Shown.');
  assert.equal(quiet.lines.length, 2);
  const verbose = capture('debug');
  verbose.logger.debug('Shown.');
  assert.equal(verbose.lines.length, 1);
  assert.equal(parseLogLevel(undefined), 'warn');
  assert.equal(parseLogLevel('info'), 'info');
  assert.throws(() => parseLogLevel('trace'), /RMHTC_LOG_LEVEL must be/);
  for (const inherited of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) assert.throws(() => parseLogLevel(inherited), /RMHTC_LOG_LEVEL must be/);
});

test('a failing sink never breaks the caller', () => {
  const logger = createLogger('error', () => { throw new Error('stderr closed'); });
  assert.doesNotThrow(() => logger.error('Unexpected.', new Error('x')));
});

test('a message line shaped like a stack frame is never logged, even after the error name changes', () => {
  const failure = new Error('Provider rejected the request:\n    at least one message is required (key sk-LEAK-1)');
  void failure.stack; // the stack text is fixed here
  failure.name = 'ProviderError';
  const framed = new Error(`first\n    at helper (/tmp/${credential}:1:2)`);
  const forged = { name: 'Error', message: 'm', stack: `Error: m\n    at leak ${credential}\n    at ${credential}\n    at real (/srv/app/file.ts:10:20)` };
  for (const thrown of [failure, framed, forged]) {
    const description = describeError(thrown);
    assert.equal(description.includes('LEAK'), false);
    assert.equal(description.includes(credential), false);
    assert.equal(description.includes('at least'), false);
  }
  assert.match(describeError(failure), /^name=ProviderError\n {4}at /);
  assert.equal(describeError(forged), 'name=Error');
});

test('a thrown plain object never contributes a stack, however it is shaped', () => {
  const body = { name: 'ProviderError', code: 'ERR_BODY', message: 'rejected', stack: `ProviderError: rejected\n    at secret (/tmp/${credential}:1:2)\n    at real (/srv/app/file.ts:10:20)` };
  assert.equal(describeError(body), 'name=ProviderError code=ERR_BODY');
});

test('stack frames of every V8 shape are kept', () => {
  const stack = ['Error: x', '    at fn (/a b/c.ts:1:2)', '    at /a/c.ts:3:4', '    at async run (file:///a/c.ts:5:6)',
    '    at new Thing (node:internal/x:7:8)', '    at Array.map (<anonymous>)', '    at async Promise.all (index 0)', '    at fn (native)'];
  assert.equal(describeError(Object.assign(new Error('x'), { stack: stack.join('\n') })), ['name=Error', ...stack.slice(1)].join('\n'));
});

test('a closed stderr pipe never crashes the process', async () => {
  const module = new URL('./logger.ts', import.meta.url).href;
  const script = `import { configureLogger, log } from ${JSON.stringify(module)};
    configureLogger('warn');
    process.stdout.write('ready ');
    process.stdin.once('data', async () => {
      for (let i = 0; i < 5; i++) { log.error('Probe.', new Error('x')); await new Promise((resolve) => setTimeout(resolve, 40)); }
      process.stdout.write('survived'); process.exit(0);
    });`;
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
    cwd: fileURLToPath(new URL('../..', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
    if (output === 'ready ') { child.stderr.destroy(); child.stdin.write('go'); } // the reader of stderr is gone before the first log line
  });
  const [code] = await once(child, 'exit');
  assert.equal(output, 'ready survived');
  assert.equal(code, 0);
});

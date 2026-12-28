import assert from 'node:assert/strict';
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
  assert.throws(() => parseLogLevel('trace'), /TMC_LOG_LEVEL must be/);
});

test('a failing sink never breaks the caller', () => {
  const logger = createLogger('error', () => { throw new Error('stderr closed'); });
  assert.doesNotThrow(() => logger.error('Unexpected.', new Error('x')));
});

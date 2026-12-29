import assert from 'node:assert/strict'
import { test } from 'node:test'
import { businessErrorResponse, type ActionProposal, type CodeExecution } from '@remind-me-how-to-code/contracts'
import i18n from './index'
import { languagePreference, resolveLanguage } from './locale'
import { formatNotice, notice, NoticeError } from './notice'
import { localizedAssessmentSummary, localizedExecutionFeedback } from './execution'
import { localizedActionReceipt, quoteLabel, receiptProposal, sessionTitle } from './presentation'
import { formatDate, formatNumber, formatRelativeTime } from './format'
import { ApiError } from '../lib/api'

test('language selection follows the browser list and falls back to English', () => {
  for (const [languages, expected] of [
    [['fr-FR', 'en-GB', 'zh-CN'], 'en'], [['en'], 'en'], [['EN-us'], 'en'],
    [['zh-CN', 'ja-JP'], 'en'], [['bad_tag', 'en-AU'], 'en'], [[], 'en'],
  ] as const) assert.equal(resolveLanguage('system', languages), expected)
  assert.equal(resolveLanguage('en', ['zh-CN']), 'en')
})

test('a saved language this build does not ship is ignored and resolves to English', () => {
  assert.equal(languagePreference('en'), 'en')
  for (const value of ['zh-CN', 'zh', 'fr', 'en-GB', null, {}, 'system']) {
    const preference = languagePreference(value)
    assert.equal(preference, 'system', String(value))
    assert.equal(resolveLanguage(preference, ['zh-CN']), 'en')
  }
})

test('current notices use only semantic identity and never treat raw failures or params as translation options', async () => {
  const locked = new ApiError(409, { code: 'UNIT_LOCKED', params: { title: 'Ownership <T>', lng: 'fr', ns: 'common' } })
  const saving = notice('common', 'errors.autosave', { path: 'original-file.rs', error: locked })
  const thrown = new NoticeError(saving)
  await i18n.changeLanguage('en')
  assert.equal(formatNotice(locked), 'This unit is locked. Generate and save the lesson for “Ownership <T>” first.')
  assert.equal(formatNotice(thrown), 'Autosave failed for original-file.rs: This unit is locked. Generate and save the lesson for “Ownership <T>” first.')
  const generic = 'Request failed. Please try again.'
  assert.equal(formatNotice(new ApiError(503, { code: 'FUTURE_ERROR' })), generic)
  assert.equal(formatNotice({ code: 'FUTURE_ERROR', error: 'Legacy raw text must never be displayed' }), generic)
  assert.equal(formatNotice(new Error('Legacy raw text must never be displayed')), generic)
  assert.equal(formatNotice('Legacy raw text must never be displayed'), generic)
  assert.equal(formatNotice({ error: 'Legacy raw text must never be displayed' }), generic)
  assert.deepEqual(businessErrorResponse({ code: 'UNIT_LOCKED', params: { title: 'Ownership', secret: 'must-not-cross' } } as never),
    { code: 'UNIT_LOCKED', params: { title: 'Ownership' } })
})

test('plural execution feedback and locale formats change only the presentation, not saved evidence', async () => {
  const execution: CodeExecution = { id: 'run', unitId: 'unit', submissionId: null, specRevision: 3, createdAt: 1,
    code: 'print("original code")', codeHash: 'hash', commands: ['python3 answer.py'], state: 'succeeded',
    plan: { language: 'python', cases: [{ args: [], expected: 'a' }, { args: ['b'], expected: 'b' }] },
    results: [true, false].map((matches, index) => ({ command: 'python3 answer.py', expected: index ? 'b' : 'a', matches,
      result: { status: 'succeeded', output: 'program output', exitCode: 0, signal: null } })) }
  const original = structuredClone(execution)
  await i18n.changeLanguage('en')
  assert.equal(localizedExecutionFeedback(execution).summary, 'Output from 1 check did not match the question’s requirements.')
  assert.equal(localizedExecutionFeedback({ ...execution, results: execution.results.map((result) => ({ ...result, matches: false })) }).summary,
    'Output from 2 checks did not match the question’s requirements.')
  assert.equal(localizedAssessmentSummary({ result: 'needs_work', summary: '', execution }), 'Output from 1 check did not match the question’s requirements.')
  assert.equal(localizedAssessmentSummary({ result: 'needs_work', summary: 'Model feedback: explain the borrowing boundary again', execution }), 'Model feedback: explain the borrowing boundary again')
  assert.equal(localizedAssessmentSummary({ result: 'pass', summary: '' }), 'Your answers meet the requirements for this assessment.')
  assert.equal(localizedAssessmentSummary({ result: 'unverified', summary: 'Model claim: passed' }),
    'No usable code execution result is available. It is not yet possible to determine whether the code meets the requirements.')
  assert.equal(formatRelativeTime(0, 120_000), '2 minutes ago')
  assert.equal(formatNumber(12345.6), '12,345.6')
  const date = new Date('2026-10-20T12:00:00Z')
  assert.equal(formatDate(date, { month: 'long', timeZone: 'UTC' }), 'October')
  assert.deepEqual(execution, original)
  await i18n.changeLanguage('fr')
  assert.equal(i18n.t('actions.copy'), 'Copy', 'An unavailable language falls back to bundled English')
})

test('host receipt and caption presentation preserves captured text, authored names and program output', async () => {
  const quote = { source: 'lesson' as const, label: 'Ownership · Lesson', caption: { kind: 'lesson' as const, name: 'Ownership' }, text: 'quoted text' }
  const proposal: ActionProposal = { id: 'action', sessionId: 'session', runId: 'run', digest: 'digest', createdAt: 1, expiresAt: 2,
    receiptId: 'receipt', state: 'failed', action: { kind: 'command', command: 'printf output', reason: 'original reason', cwd: '/project' },
    result: { status: 'failed', output: 'program output\n', stdout: 'program output\n', exitCode: 7, signal: null } }
  const original = structuredClone({ quote, proposal })
  await i18n.changeLanguage('en')
  assert.equal(quoteLabel(quote), 'Ownership · Lesson')
  assert.equal(quoteLabel({ source: 'terminal', label: 'Captured terminal label', caption: { kind: 'terminal' }, text: 'quoted text' }), 'Terminal output')
  assert.equal(quoteLabel({ source: 'code', label: 'src/original.rs · Captured selection label', caption: { kind: 'selection', name: 'src/original.rs' }, text: 'quoted text' }), 'src/original.rs · Selected code')
  assert.equal(quoteLabel({ source: 'terminal', label: 'Captured terminal label', text: 'quoted text' }), 'Captured terminal label', 'Captured text without semantic metadata is content, not a template to guess')
  assert.equal(quoteLabel({ source: 'lesson', label: 'Custom quote name', text: 'quoted text' }), 'Custom quote name')
  assert.equal(sessionTitle({ title: '', scope: 'route' }), 'Learning roadmap')
  assert.equal(sessionTitle({ title: '', scope: 'route' }, false), 'New conversation')
  assert.equal(sessionTitle({ title: '', scope: 'intake' }), 'Learning requirements')
  assert.equal(sessionTitle({ title: '', scope: 'intake' }, false), 'New conversation')
  assert.equal(sessionTitle({ title: '', scope: 'unit' }), 'New conversation')
  assert.equal(sessionTitle({ title: 'My requirements', scope: 'intake' }), 'My requirements', 'Nonempty titles are authored content in every scope')
  assert.equal(sessionTitle({ title: 'My roadmap', scope: 'route' }), 'My roadmap')
  assert.equal(sessionTitle({ title: 'New conversation', scope: 'route' }), 'New conversation')
  assert.equal(sessionTitle({ title: 'My requirements', scope: 'unit' }), 'My requirements')
  assert.equal(sessionTitle({ title: 'New conversation · custom', scope: 'unit' }), 'New conversation · custom')
  assert.equal(localizedActionReceipt(proposal), 'Command execution failed. Exit code 7.\nprogram output\n')
  const message = { id: 'receipt', text: 'Durable compatibility text' }
  assert.equal(receiptProposal(message, [proposal]), proposal)
  assert.equal(receiptProposal({ ...message, id: 'authored', text: localizedActionReceipt(proposal) }, [proposal]), undefined)
  const { receiptId: _, ...legacy } = proposal
  assert.equal(receiptProposal({ ...message, text: localizedActionReceipt(legacy) }, [legacy]), undefined, 'No prose-based legacy matching remains')
  assert.equal(localizedActionReceipt({ ...proposal, result: { ...proposal.result!, error: { code: 'ACTION_FILE_CHANGED' } } }),
    'Command execution failed. Exit code 7.\nThe file has changed. Generate a new proposal.')
  assert.equal(localizedActionReceipt({ ...proposal, result: { ...proposal.result!, error: { code: 'FUTURE_ERROR' } as never } }),
    'Command execution failed. Exit code 7.\nRequest failed. Please try again.', 'Unknown host failures never fall back to raw strings')
  assert.equal(localizedActionReceipt({ ...proposal, state: 'rejected', result: null, action: { kind: 'tool', server: 'notes', tool: 'ping', arguments: '{}', reason: '', cwd: '/project' } }),
    'MCP tool call rejected: notes / ping.', 'An MCP call receipt names the server and the tool, not the arguments')
  assert.deepEqual({ quote, proposal }, original)
})

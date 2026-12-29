import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { TeachingRuntime } from '../../apps/server/src/agents/runtime';
import { reply, response, syntheticSource } from '../../apps/server/src/agents/test-support';
import { Actions } from '../../apps/server/src/modules/actions';
import { Assessments } from '../../apps/server/src/modules/assessments';
import { Executions } from '../../apps/server/src/modules/executions';
import { Learning } from '../../apps/server/src/modules/learning';
import { Projects } from '../../apps/server/src/modules/projects';
import { openDatabase } from '../../apps/server/src/storage/database';
import { seedWorkspaces } from '../seed-workspaces';

test.use({ locale: 'en-US', viewport: { width: 1440, height: 1000 }, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } });
const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: `artifacts/i18n-${name}-${info.project.name}.png`, animations: 'disabled' });
async function settings(page: Page) {
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
}

test('first render is English for every browser locale and ignores a stale saved language', async ({ browser, baseURL }) => {
  for (const [locale, saved] of [['en-GB', null], ['zh-SG', null], ['zh-TW', null], ['fr-FR', null], ['en-US', 'zh-CN'], ['fr-FR', 'fr']] as const) {
    const context = await browser.newContext({ baseURL, locale });
    try {
      const page = await context.newPage();
      if (saved) await page.addInitScript((value) => localStorage.setItem('rmhtc-language', value), saved);
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      await expect(page.getByRole('heading', { name: 'What would you like to learn today?' })).toBeVisible();
      await expect(page).toHaveTitle('Remind Me How To Code · Learn coding with an Agent');
    } finally { await context.close(); }
  }
  const context = await browser.newContext({ baseURL, locale: 'en-US' });
  try {
    const page = await context.newPage();
    await page.addInitScript(() => Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Blocked', 'SecurityError'); } }));
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('heading', { name: 'What would you like to learn today?' })).toBeVisible();
  } finally { await context.close(); }
});

test('a save failure keeps the editor, drafts and terminal, and the original error notice can be retried', async ({ page }, info) => {
  const data = seedWorkspaces(seed(info).root, { learning: 'Language check Rust', other: 'Language check Python' });
  const sockets: string[] = [], errors: string[] = [];
  page.on('websocket', (socket) => sockets.push(socket.url()));
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`);
  await expect(page.getByRole('heading', { name: 'Ownership and borrowing', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await page.getByRole('treeitem', { name: 'src', exact: true }).press('ArrowRight');
  await page.getByRole('treeitem', { name: 'main.rs', exact: true }).click();
  const terminal = page.getByRole('textbox', { name: 'Local terminal input', exact: true });
  const restart = page.getByRole('button', { name: 'New terminal', exact: true });
  if (await restart.isVisible()) { await restart.click(); await expect(restart).toHaveCount(0); }
  await terminal.pressSequentially('export RMHTC_I18N=kept; printf "I18N_READY\\n"');
  await terminal.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('I18N_READY');
  const originalTerminal = await terminal.elementHandle();
  const editor = page.getByRole('textbox', { name: 'Edit main.rs', exact: true });
  const originalEditor = await editor.elementHandle();
  const draft = page.getByRole('textbox', { name: 'Ask Agent', exact: true });
  await draft.fill('A question draft that stays · unsent');
  await page.route('**/project/save', (route) => route.fulfill({ status: 422, json: { error: 'Raw server text', code: 'PROJECT_TEXT_REQUIRED' } }));
  await editor.fill('// original code · unsaved after failure');
  const saveError = page.getByRole('alert').filter({ hasText: 'The file must be UTF-8 text no larger than 1 MB.' });
  await expect(saveError).toBeVisible();
  await expect(page.locator('body')).not.toContainText('Raw server text');
  const connectionCount = sockets.length;
  await expect(draft).toHaveValue('A question draft that stays · unsent');
  await expect(editor).toHaveText('// original code · unsaved after failure', { useInnerText: true });
  expect(await originalEditor!.evaluate((element) => element.isConnected)).toBe(true);
  expect(await originalTerminal!.evaluate((element) => element.isConnected)).toBe(true);
  expect(sockets.length).toBe(connectionCount);
  await shot(page, info, 'workbench-error-en');
  await page.unroute('**/project/save');
  await page.getByRole('button', { name: 'Retry', exact: true }).first().click();
  await expect(saveError).toHaveCount(0);
  await terminal.pressSequentially('printf "I18N_%s\\n" "$RMHTC_I18N"'); await terminal.press('Enter');
  await expect(page.locator('.xterm-rows')).toContainText('I18N_kept');
  await shot(page, info, 'workbench-en');
  await page.getByRole('button', { name: 'Stop terminal', exact: true }).click();
  await page.goto(`/?space=${data.spaceId}&tab=result&unit=${data.unitIds[0]}&record=${data.recordId}`);
  await expect(page.getByText('Acceptance record: more evidence needed', { exact: true })).toBeVisible();
  await expect(page.getByText('Historical explanation', { exact: true })).toBeHidden();
  await page.getByText('View my answers', { exact: true }).click();
  await expect(page.getByText('Historical explanation', { exact: true })).toBeVisible();
  await shot(page, info, 'result-en');
  expect(errors).toEqual([]);
});

test('English settings and library fit a narrow screen', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await settings(page);
  const panel = page.getByRole('region', { name: 'Application settings', exact: true });
  await expect(panel.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await shot(page, info, 'settings-mobile-en');
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Library', exact: true })).toBeVisible();
  expect(await page.getByRole('region', { name: 'Library', exact: true }).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await shot(page, info, 'library-mobile-en');
});

test('MCP connection failures show the catalog message, including after reload', async ({ page }, info) => {
  await page.goto('/');
  await settings(page);
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  await page.getByRole('button', { name: 'Add MCP Server', exact: true }).click();
  await page.getByLabel('Server name', { exact: true }).fill(`missing-${info.project.name}`);
  await page.getByLabel('Launch command', { exact: true }).fill('/rmhtc-i18n-no-such-executable');
  await page.getByRole('button', { name: 'Add server', exact: true }).click();
  const server = page.getByRole('listitem', { name: `missing-${info.project.name}`, exact: true });
  await expect(server).toContainText('Connection failed');
  await shot(page, info, 'mcp-error-en');
  await expect(server.getByRole('alert')).toHaveText('Unable to connect. Check the command, address, and authentication settings.');
  // Settings own a URL, so a reload stays on the settings page.
  await page.reload();
  await page.getByRole('tab', { name: 'MCP', exact: true }).click();
  await expect(server.getByRole('alert')).toHaveText('Unable to connect. Check the command, address, and authentication settings.');
  await server.getByRole('button', { name: `Configure missing-${info.project.name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete server', exact: true }).click();
  await expect(server).toHaveCount(0);
});

test('persisted run failures, action receipts and default titles render from the catalog without changing content or rerunning commands', async ({ page }, info) => {
  const data = seedWorkspaces(seed(info).root, { learning: 'Persisted notices check', other: 'Original comparison' });
  const db = openDatabase(join(data.root, 'app.db')), learning = new Learning(db), projects = new Projects(data.root);
  const actions = new Actions(learning, projects);
  let truncated = false;
  const runtime = new TeachingRuntime(learning, syntheticSource, { actions, projectDirectory: (space) => projects.root(space),
    stream: () => response(reply([{ type: 'text', text: 'Model text: this content stays unchanged.' }], truncated ? 'length' : 'stop')) });
  try {
    const session = learning.createSession(data.spaceId, { scope: 'unit', unitId: data.unitIds[0] });
    const first = runtime.submit(data.spaceId, session.id, randomUUID(), { text: 'User text', quote: null, draftRevision: 0 });
    await runtime.idle(first.run.id);
    expect(runtime.get(data.spaceId, first.run.id).state).toBe('succeeded');
    for (const [kind, input] of [
      ['file', { path: 'src/i18n.txt', content: 'File text', reason: 'Save the text' }],
      ['command', { command: "printf 'program output\\n'; printf 'once\\n' >> i18n-count.txt; exit 7", reason: 'Verify failure output is kept as is' }],
    ] as const) {
      const proposal = actions.prepare(data.spaceId, session.id, first.run.id, kind, input);
      actions.save(data.spaceId, proposal);
      actions.decide(data.spaceId, proposal.id, { digest: proposal.digest, decision: 'confirm' });
      await actions.idle(proposal.id);
    }
    truncated = true;
    const last = runtime.submit(data.spaceId, session.id, randomUUID(), { text: 'Check truncation', quote: null, draftRevision: learning.session(data.spaceId, session.id).draft.revision });
    await runtime.idle(last.run.id);
    expect(runtime.get(data.spaceId, last.run.id).error).toEqual({ code: 'MODEL_OUTPUT_TRUNCATED' });
    await runtime.close();
    const messages = learning.session(data.spaceId, session.id).messages;
    const proposals = actions.list(data.spaceId, session.id);

    await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`);
    await page.getByRole('button', { name: 'Switch conversation', exact: true }).click();
    await page.getByRole('menuitem').filter({ hasText: 'New conversation' }).first().click();
    const agent = page.getByRole('complementary', { name: 'Agent', exact: true });
    const failure = agent.getByRole('alert').filter({ hasText: /The model output was truncated/ });
    await expect(agent).toContainText('File change completed: src/i18n.txt.');
    await expect(agent).toContainText('Command execution failed. Exit code 7.');
    await expect(agent).toContainText('program output');
    await expect(agent).toContainText('Model text: this content stays unchanged.');
    await expect(failure).toContainText('The model output was truncated. Generated artifacts were not saved.');
    await shot(page, info, 'persisted-notices-en');
    await page.reload();
    await expect(page.getByRole('button', { name: 'Switch conversation', exact: true })).toContainText('New conversation');
    await expect(agent).toContainText('Command execution failed. Exit code 7.');
    await expect(failure).toContainText('The model output was truncated. Generated artifacts were not saved.');
    expect(learning.session(data.spaceId, session.id).messages).toEqual(messages);
    expect(actions.list(data.spaceId, session.id)).toEqual(proposals);
    expect(projects.read(data.spaceId, 'i18n-count.txt').content).toBe('once\n');
    expect(projects.read(data.spaceId, 'src/i18n.txt').content).toBe('File text');
  } finally { await runtime.close(); await actions.close(); db.close(); }
});

test('assessment history shows host summaries from the catalog while preserving authored feedback and real execution output', async ({ page }, info) => {
  const data = seedWorkspaces(seed(info).root, { learning: 'Assessment summary check', other: 'Record comparison' });
  const db = openDatabase(join(data.root, 'app.db')), learning = new Learning(db), assessments = new Assessments(learning), executions = new Executions(learning);
  try {
    const codeUnit = data.unitIds[0]!, reasoningUnit = data.unitIds[1]!;
    const records: { id: string; unit: string; english: string }[] = [];
    for (const [unit, q2Kind] of [[reasoningUnit, 'reasoning'], [codeUnit, 'code']] as const) {
      const spec = assessments.saveSpec(data.spaceId, unit, { public: { q1: 'Explanation text', q2: 'Exercise text', q2Kind,
        ...(q2Kind === 'code' ? { execution: { language: 'bash', cases: [{ args: [], expected: 'expected' }] } } : {}) },
      rubric: { q1: { answer: 'Explanation', criteria: ['Gives an example'] }, q2: { answer: 'Exercise', criteria: ['Meets the requirements'] } } },
      { requirement: learning.space(data.spaceId).requirement.revision, route: 1, lesson: 1 }, 1);
      const fixed = assessments.submit(data.spaceId, unit, { kind: 'evaluation', revision: learning.unit(data.spaceId, unit).draft.revision,
        specRevision: spec.revision, q1: 'Answer text', q2: "printf 'real program output\\n'" });
      const record = assessments.grade(data.spaceId, unit, fixed, { result: 'pass', summary: 'Model pass feedback' });
      records.push({ id: record.id, unit, english: q2Kind === 'code'
        ? 'No usable code execution result is available. It is not yet possible to determine whether the code meets the requirements.'
        : 'Your answers meet the requirements for this assessment.' });
      expect(record.summary).toBe('');
      if (q2Kind === 'code') {
        const fixed = assessments.submit(data.spaceId, unit, { kind: 'evaluation', revision: learning.unit(data.spaceId, unit).draft.revision,
          specRevision: spec.revision, q1: 'Answer text', q2: "printf 'real program output\\n'" });
        const execution = executions.create(data.spaceId, unit, { specRevision: spec.revision, code: fixed.submission.answers.q2 }, fixed.submission.id);
        fixed.submission.evidence = { kind: 'local', execution: await executions.run(data.spaceId, execution.id) };
        const mismatch = assessments.grade(data.spaceId, unit, fixed, { result: 'pass', summary: 'The model cannot override execution facts' });
        expect(mismatch.summary).toBe('');
        records.push({ id: mismatch.id, unit, english: 'Output from 1 check did not match the question’s requirements.' });
      }
    }
    for (const record of records) {
      await page.goto(`/?space=${data.spaceId}&tab=result&unit=${record.unit}&record=${record.id}`);
      await expect(page.getByText(record.english, { exact: true }).first()).toBeVisible();
      await shot(page, info, `summary-${record.id === records.at(-1)!.id ? 'mismatch' : record.unit === codeUnit ? 'unverified' : 'pass'}-en`);
      await page.reload();
      await expect(page.getByText(record.english, { exact: true }).first()).toBeVisible();
      expect(learning.record(data.spaceId, record.id).summary).toBe('');
    }
    await expect(page.getByTestId('code-execution').getByText('Actual output: real program output', { exact: true })).toBeVisible();
    await page.goto(`/?space=${data.spaceId}&tab=result&unit=${codeUnit}&record=${data.recordId}`);
    await expect(page.getByText('Acceptance record: more evidence needed', { exact: true })).toBeVisible();
  } finally { await executions.close(); db.close(); }
});

test('unknown, unstructured and native request failures never expose raw server text', async ({ page }) => {
  let failure: 'unknown' | 'unstructured' | 'network' = 'unknown';
  await page.route('**/api/library', (route) => failure === 'network' ? route.abort('failed') : route.fulfill({ status: 503,
    json: { ...(failure === 'unknown' ? { code: 'FUTURE_ERROR' } : {}), error: 'Legacy raw text must never be displayed' } }));
  await page.goto('/');
  for (const value of ['unknown', 'unstructured', 'network'] as const) {
    failure = value;
    await page.goto('/library');
    // A server answer without a known code is a failed request; no answer at all means the local service is unreachable.
    await expect(page.getByRole('alert')).toContainText(value === 'network' ? 'Cannot connect to the local service. Please try again.' : 'Request failed. Please try again.');
    await expect(page.locator('body')).not.toContainText('Legacy raw text must never be displayed');
  }
  await page.unroute('**/api/library');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Upload files', exact: true })).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('marker catalogs expose untranslated text and accessibility attributes across settings and dialogs', async ({ page }, info) => {
  test.skip(info.project.name !== 'development', 'Catalog injection uses Vite modules; production exercises the real bundled catalogs above.');
  await page.goto('/');
  const opaque = await page.evaluate(async () => {
    const modulePath = '/src/lib/api.ts';
    const { api } = await import(modulePath);
    const [spaces, model, search] = await Promise.all([api('/spaces'), api('/settings/model'), api('/settings/search')]);
    return [...spaces.map((space: { name: string }) => space.name),
      ...model.providers.flatMap((provider: { id: string; name: string }) => [provider.id, provider.name]),
      ...search.providers.flatMap((provider: { id: string; name: string }) => [provider.id, provider.name])];
  });
  await page.evaluate(async () => {
    const modulePath = '/src/i18n/index.ts';
    const { default: i18n } = await import(modulePath);
    const mark = (value: unknown, path: string): unknown => typeof value === 'string'
      ? `⟦${path}⟧${(value.match(/{{[^}]+}}/g) ?? []).join(' ')}`
      : Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [key, mark(entry, `${path}.${key}`)]));
    for (const namespace of i18n.options.ns) i18n.addResourceBundle('en', namespace, mark(i18n.getResourceBundle('en', namespace), namespace), true, true);
    await i18n.changeLanguage('en');
  });
  await page.getByRole('button', { name: '⟦settings.openSettings⟧', exact: true }).click();
  const unmarked = () => page.evaluate((content) => {
    const allowed = new Set(['Remind Me How To Code', 'Agent', 'YOLO', 'IDE', 'Enter', 'Shift', 'CRLF', 'UTF-8', 'npx', 'https://example.com/mcp', ...content]);
    const violations: string[] = [];
    const inspect = (value: string) => {
      const remainder = value.replace(/⟦[^⟧]*⟧/g, '').trim();
      if (/\p{L}/u.test(remainder) && !allowed.has(remainder)) violations.push(remainder);
    };
    const visible = (element: Element) => element.checkVisibility() && !element.closest('[aria-hidden="true"], [inert], [translate="no"]');
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (parent && !['SCRIPT', 'STYLE'].includes(parent.tagName) && visible(parent)) inspect(walker.currentNode.textContent ?? '');
    }
    for (const element of document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) if (visible(element)) {
      for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) inspect(element.getAttribute(attribute) ?? '');
    }
    return [...new Set(violations)];
  }, opaque);
  const audit = async (state: string) => expect(await unmarked(), state).toEqual([]);
  await expect(page.getByRole('heading', { name: '⟦settings.title⟧', exact: true })).toBeVisible();
  await audit('model settings');
  await page.getByRole('tab', { name: '⟦settings.categories.mcp⟧', exact: true }).click();
  await page.getByRole('button', { name: '⟦settings.mcp.addServer⟧', exact: true }).click();
  await audit('stdio server dialog');
  await page.getByRole('tab', { name: '⟦settings.mcpEditor.http⟧', exact: true }).click();
  await audit('HTTP server dialog');
  await page.getByRole('dialog').getByRole('button', { name: '⟦common.actions.closeDialog⟧', exact: true }).click();
  await page.getByRole('tab', { name: '⟦settings.categories.skills⟧', exact: true }).click();
  await audit('skills settings');
  await page.getByRole('tab', { name: '⟦settings.categories.search⟧', exact: true }).click();
  await expect(page.getByRole('tabpanel', { name: '⟦settings.categories.search⟧', exact: true })).toBeVisible();
  await audit('search settings');
  await page.getByRole('button', { name: '⟦settings.back⟧', exact: true }).click();
  await audit('home');
  await page.getByRole('button', { name: '⟦library.title⟧', exact: true }).click();
  await expect(page.getByRole('heading', { name: '⟦library.title⟧', exact: true })).toBeVisible();
  await audit('library');
  await page.evaluate(() => {
    const button = document.createElement('button');
    button.id = 'i18n-omission-probe'; button.textContent = 'Planted untranslated button'; document.body.append(button);
  });
  expect(await unmarked()).toContain('Planted untranslated button');
  await page.locator('#i18n-omission-probe').evaluate((button) => button.remove());
  await audit('probe removed');
});

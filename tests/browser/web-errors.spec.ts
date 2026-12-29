import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { seedWorkspaces } from '../seed-workspaces';

test.use({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;

test('a run that cannot be followed shows an error with Retry, and the error goes away when the service answers again', async ({ page }, info) => {
  const data = seed(info);
  let down = true;
  const run = (state: 'running' | 'succeeded') => ({ id: 'run-unreachable', unitId: null, sessionId: null, kind: 'lesson', state, error: null, cancelled: false, createdAt: 1 });
  await page.route(`**/api/spaces/${data.spaceId}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, runs: [...body.runs, run(down ? 'running' : 'succeeded')] } });
  });
  await page.route(/\/runs\/run-unreachable\/(?:stream|events)/, (route) => down
    ? route.fulfill({ status: 503, json: { code: 'LOCAL_DATA_UNAVAILABLE' } })
    : route.fulfill({ json: { run: run('succeeded'), events: [] } }));
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  const alert = page.getByRole('alert').filter({ hasText: 'Unable to save or read local data' });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(alert.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  down = false;
  await expect(alert).toHaveCount(0, { timeout: 15_000 });
});

const visible = (page: Page, label: string) => page.getByRole('textbox', { name: label, exact: true }).filter({ visible: true });

async function openIde(page: Page, info: TestInfo, files: Record<string, string>) {
  const data = seed(info), root = join(data.root, 'projects', data.spaceId);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(root, name), content);
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  const row = page.getByRole('main').locator('li').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: 'Ownership and borrowing' }) });
  await row.getByRole('button', { name: /^(Enter|Continue|Review)$/ }).click();
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  return { root, tree: page.getByRole('tree', { name: 'Project file tree', exact: true }), ide: page.getByRole('region', { name: 'IDE and terminal', exact: true }) };
}

test('a file that changed on disk is kept apart from the editor text until the learner chooses', async ({ page }, info) => {
  const { root, tree, ide } = await openIde(page, info, { 'changed-after-failure.rs': '// base', 'changed-in-time.rs': '// base' });
  const status = (text: RegExp) => ide.getByRole('status').filter({ hasText: text });
  // The disk moved while a save was failing, for example an Agent change the learner accepted.
  let outage = true;
  await page.route('**/project/save', (route) => outage ? route.fulfill({ status: 503, json: { error: 'Test write failure' } }) : route.continue());
  await tree.getByRole('treeitem', { name: 'changed-after-failure.rs', exact: true }).click();
  const editor = visible(page, 'Edit changed-after-failure.rs');
  const file = join(root, 'changed-after-failure.rs');
  await editor.fill('// mine 1');
  await expect(status(/^Save failed$/)).toBeVisible();
  writeFileSync(file, '// accepted agent change');
  outage = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(status(/^Changed on disk$/)).toBeVisible();
  await expect(ide.getByRole('tab', { name: /changed-after-failure\.rs/ }).getByRole('img', { name: 'Changed on disk' })).toBeVisible();
  await expect(tree.getByRole('treeitem', { name: 'changed-after-failure.rs', exact: true }).getByRole('img', { name: 'Changed on disk' })).toBeVisible();
  await page.screenshot({ path: `artifacts/web-errors-conflict-${info.project.name}.png` });
  await editor.pressSequentially(' and more');
  await expect(editor).toHaveText('// mine 1 and more', { useInnerText: true });
  await page.waitForTimeout(1500);
  expect(readFileSync(file, 'utf8')).toBe('// accepted agent change');
  await ide.getByRole('button', { name: 'Reload from disk', exact: true }).click();
  await expect(editor).toHaveText('// accepted agent change', { useInnerText: true });
  await expect(status(/^Saved$/)).toBeVisible();
  await expect(page.locator('[data-save-issue]')).toHaveCount(0);
  expect(readFileSync(file, 'utf8')).toBe('// accepted agent change');
  // The disk moved without any earlier failure: the save is refused as out of date, and the same choice applies.
  await tree.getByRole('treeitem', { name: 'changed-in-time.rs', exact: true }).click();
  const second = visible(page, 'Edit changed-in-time.rs');
  const other = join(root, 'changed-in-time.rs');
  await expect(second).toHaveText('// base', { useInnerText: true });
  writeFileSync(other, '// accepted agent change 2');
  await second.press('End'); await second.pressSequentially('!');
  await expect(status(/^Changed on disk$/)).toBeVisible();
  expect(readFileSync(other, 'utf8')).toBe('// accepted agent change 2');
  await ide.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await expect.poll(() => readFileSync(other, 'utf8')).toBe('// base!');
  await expect(status(/^Saved$/)).toBeVisible();
  await expect(page.locator('[data-save-issue]')).toHaveCount(0);
});

test('a file whose autosave failed keeps its mark after another action hides the error banner', async ({ page }, info) => {
  const { root, tree, ide } = await openIde(page, info, { 'unsaved-mark.rs': '// base', 'unsaved-other.rs': '// other' });
  let outage = true;
  await page.route('**/project/save', (route) => outage ? route.fulfill({ status: 503, json: { error: 'Test write failure' } }) : route.continue());
  await tree.getByRole('treeitem', { name: 'unsaved-mark.rs', exact: true }).click();
  const editor = visible(page, 'Edit unsaved-mark.rs');
  await editor.fill('// not saved');
  const banner = page.getByRole('alert').filter({ hasText: 'Autosave failed for unsaved-mark.rs' });
  await expect(banner).toBeVisible();
  await tree.getByRole('treeitem', { name: 'unsaved-other.rs', exact: true }).click();
  await expect(visible(page, 'Edit unsaved-other.rs')).toBeVisible();
  await expect(banner).toHaveCount(0);
  const mark = (scope: ReturnType<Page['locator']>) => scope.getByRole('img', { name: 'Save failed' });
  await expect(mark(ide.getByRole('tab', { name: /unsaved-mark\.rs/ }))).toBeVisible();
  await expect(mark(tree.getByRole('treeitem', { name: 'unsaved-mark.rs', exact: true }))).toBeVisible();
  await expect(mark(tree.getByRole('treeitem', { name: 'unsaved-other.rs', exact: true }))).toHaveCount(0);
  outage = false;
  await tree.getByRole('treeitem', { name: 'unsaved-mark.rs', exact: true }).click();
  await editor.press('End'); await editor.pressSequentially('!');
  await expect.poll(() => readFileSync(join(root, 'unsaved-mark.rs'), 'utf8')).toBe('// not saved!');
  await expect(page.locator('[data-save-issue]')).toHaveCount(0);
});

/** A workspace with one running task whose stream and events the test controls. */
async function followRun(page: Page, spaceId: string, behave: { events: () => 'down' | 'failed' }) {
  const run = (state: 'running' | 'failed') => ({ id: 'run-controlled', unitId: null, sessionId: null, kind: 'lesson', state, error: null, cancelled: false, createdAt: 1 });
  // An open stream never ends, like the real one; a route cannot hold a response open, so the page's fetch answers for it.
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = (input, init) => String(input instanceof Request ? input.url : input).includes('/runs/run-controlled/stream') && (window as unknown as { streamOpen?: boolean }).streamOpen
      ? Promise.resolve(new Response(new ReadableStream({ start(stream) { stream.enqueue(new TextEncoder().encode(': keep-alive\n\n')); } }), { headers: { 'Content-Type': 'text/event-stream' } }))
      : original(input, init);
  });
  await page.route(`**/api/spaces/${spaceId}`, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: { ...body, runs: [...body.runs, run(behave.events() === 'failed' ? 'failed' : 'running')] } });
  });
  await page.route(/\/runs\/run-controlled\/stream/, (route) => route.fulfill({ status: 503, json: { code: 'LOCAL_DATA_UNAVAILABLE' } }));
  await page.route(/\/runs\/run-controlled\/events/, (route) => behave.events() === 'down'
    ? route.fulfill({ status: 503, json: { code: 'LOCAL_DATA_UNAVAILABLE' } })
    : route.fulfill({ json: { run: { ...run('failed'), error: { code: 'LOCAL_ACTION_FAILED' } }, events: [{ runId: 'run-controlled', seq: 1, data: { type: 'state', state: 'failed', error: { code: 'LOCAL_ACTION_FAILED' } } }] } }));
}

test('the error about a run goes away as soon as its stream is open again, not only after the next disconnect', async ({ page }, info) => {
  const data = seed(info);
  await followRun(page, data.spaceId, { events: () => 'down' });
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  const alert = page.getByRole('alert').filter({ hasText: 'Unable to save or read local data' });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  // The service answers the stream again and keeps it open; reading the events stays broken.
  await page.evaluate(() => { (window as unknown as { streamOpen: boolean }).streamOpen = true; });
  await expect(alert).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(2500);
  await expect(alert).toHaveCount(0);
});

test('an unrelated error that arrives while the stream error is shown is not wiped when the stream recovers', async ({ page }, info) => {
  const data = seed(info);
  let phase: 'down' | 'failed' = 'down';
  await followRun(page, data.spaceId, { events: () => phase });
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to save or read local data' })).toBeVisible({ timeout: 15_000 });
  // The run ends with its own failure, read while recovering.
  phase = 'failed';
  const failed = page.getByRole('alert').filter({ hasText: 'The local action failed' });
  await expect(failed).toBeVisible({ timeout: 10_000 });
  await page.waitForTimeout(2500);
  await expect(failed).toBeVisible();
  await expect(failed.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
});

test('a failed Reload from disk keeps the choice open, and Keep mine removes the message that sent the learner there', async ({ page }, info) => {
  const { root, tree, ide } = await openIde(page, info, { 'conflict-reload.rs': '// base' });
  const file = join(root, 'conflict-reload.rs');
  await tree.getByRole('treeitem', { name: 'conflict-reload.rs', exact: true }).click();
  const editor = visible(page, 'Edit conflict-reload.rs');
  await expect(editor).toHaveText('// base', { useInnerText: true });
  writeFileSync(file, '// accepted agent change');
  await editor.press('End'); await editor.pressSequentially('!');
  const changed = ide.getByRole('status').filter({ hasText: /^Changed on disk$/ });
  await expect(changed).toBeVisible();
  let broken = true;
  await page.route(/\/project\/file\?path=conflict-reload\.rs/, (route) => broken ? route.fulfill({ status: 503, json: { code: 'LOCAL_DATA_UNAVAILABLE' } }) : route.continue());
  await ide.getByRole('button', { name: 'Reload from disk', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Unable to save or read local data' })).toBeVisible();
  await expect(changed).toBeVisible();
  await expect(ide.getByRole('button', { name: 'Keep mine', exact: true })).toBeVisible();
  await expect(page.locator('[data-save-issue="conflict"]').first()).toBeVisible();
  await expect(editor).toHaveText('// base!', { useInnerText: true });
  broken = false;
  await ide.getByRole('button', { name: 'Reload from disk', exact: true }).click();
  await expect(editor).toHaveText('// accepted agent change', { useInnerText: true });
  await expect(page.locator('[data-save-issue]')).toHaveCount(0);
  // Renaming needs everything saved, so a conflicted file stops it with a message; choosing removes that message.
  await editor.click(); await editor.press('ControlOrMeta+End'); await editor.pressSequentially('?');
  await expect.poll(() => readFileSync(file, 'utf8')).toBe('// accepted agent change?');
  writeFileSync(file, '// changed again');
  await editor.pressSequentially('?');
  await expect(changed).toBeVisible();
  await tree.getByRole('treeitem', { name: 'conflict-reload.rs', exact: true }).press('F2');
  await visible(page, 'Rename').fill('conflict-renamed.rs');
  await visible(page, 'Rename').press('Enter');
  const message = page.getByRole('alert').filter({ hasText: 'conflict-reload.rs changed on disk' });
  await expect(message.first()).toBeVisible();
  await visible(page, 'Rename').press('Escape');
  await ide.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await expect(message).toHaveCount(0);
});

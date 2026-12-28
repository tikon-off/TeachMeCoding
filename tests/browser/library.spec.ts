import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { seedWorkspaces } from '../seed-workspaces';

test.use({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } });
const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
const capture = async (page: Page, info: TestInfo, state: string) => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `artifacts/library-${state}-${info.project.name}.png`, animations: 'disabled' });
};

test('standalone library uploads arbitrary bytes, retries safely, shares globally and preserves navigation', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  const home = page.getByRole('textbox', { name: 'What would you like to learn?', exact: true });
  await home.fill('Keep my learning requirement after returning from the library');
  await capture(page, info, 'home');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, info, 'home-mobile');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page).toHaveURL(/\/library$/);
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await expect(home).toBeHidden();
  await expect(library.getByRole('heading', { name: 'Library', exact: true })).toBeFocused();
  await expect(library.getByText('No materials yet', { exact: true })).toBeVisible();
  await expect(library.getByRole('tablist')).toHaveCount(0);
  await expect(library.getByRole('switch')).toHaveCount(0);
  await capture(page, info, 'empty');
  const picker = library.getByLabel('Choose material files', { exact: true });
  expect(await picker.getAttribute('accept')).toBeNull();
  const bytes = Buffer.from([0, 255, 130, 13, 10, 42]);
  const names = [`custom material-${info.project.name}.unknown-format`, 'study-notes.md', 'rust-intro.pdf', 'project-requirements.docx'];
  let dropped = false;
  await page.route('**/api/library/files?*', async (route) => {
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); }
    else await route.continue();
  });
  await picker.setInputFiles([
    { name: names[0]!, mimeType: 'application/octet-stream', buffer: bytes },
    { name: names[1]!, mimeType: 'text/markdown', buffer: Buffer.from('# study-notes\nReference material') },
    { name: names[2]!, mimeType: 'application/pdf', buffer: readFileSync(new URL('../fixtures/library-reference.pdf', import.meta.url)) },
    { name: names[3]!, mimeType: 'application/octet-stream', buffer: readFileSync(new URL('../fixtures/library-reference.docx', import.meta.url)) },
  ]);
  await expect(library.getByRole('alert')).toBeVisible();
  await capture(page, info, 'retry');
  await library.getByRole('button', { name: 'Retry upload', exact: true }).click();
  for (const name of names) await expect(library.getByRole('listitem', { name, exact: true })).toHaveCount(1);
  await expect(library.getByText('4 files', { exact: true })).toBeVisible();
  await expect(library.getByRole('button', { name: 'Upload files', exact: true })).toBeEnabled();
  await capture(page, info, 'default');
  await library.getByRole('textbox', { name: 'Filter materials', exact: true }).fill('  rUST  ');
  await expect(library.getByRole('listitem')).toHaveCount(1);
  await expect(library.getByRole('listitem')).toHaveAttribute('aria-label', 'rust-intro.pdf');
  await library.getByRole('textbox', { name: 'Filter materials', exact: true }).fill('not-a-file');
  await expect(library.getByText('No matching materials', { exact: true })).toBeVisible();
  await library.getByRole('textbox', { name: 'Filter materials', exact: true }).fill('');
  await library.getByRole('button', { name: 'More actions for project-requirements.docx', exact: true }).click();
  await capture(page, info, 'menu');
  await page.keyboard.press('Escape');
  await library.getByRole('button', { name: `More actions for ${names[0]}`, exact: true }).click();
  const downloading = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: 'Download', exact: true }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(names[0]);
  expect(readFileSync((await download.path())!)).toEqual(bytes);
  await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 5000 });
  await page.goBack(); await expect(home).toHaveValue('Keep my learning requirement after returning from the library');
  await expect(page.getByRole('button', { name: 'Library', exact: true })).toBeFocused();
  await page.goForward(); await expect(library).toBeVisible();
  await library.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(home).toHaveValue('Keep my learning requirement after returning from the library');
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await page.reload(); await expect(page).toHaveURL(/\/library$/);
  await expect(library.getByRole('listitem')).toHaveCount(4);
  await expect(library.getByRole('switch')).toHaveCount(0);
  await library.getByRole('button', { name: `More actions for ${names[0]}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await capture(page, info, 'delete-confirmation');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(library.getByRole('listitem', { name: names[0]!, exact: true })).toBeVisible();
  let deleteDropped = false;
  await page.route('**/api/library/files/*/delete', async (route) => {
    if (!deleteDropped) { deleteDropped = true; await route.fetch(); await route.abort(); }
    else await route.continue();
  });
  await library.getByRole('button', { name: `More actions for ${names[0]}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Delete file', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Delete file', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(library.getByRole('listitem', { name: names[0]!, exact: true })).toHaveCount(0);
  await page.goto(`/?space=${seed(info).otherId}`);
  await page.getByRole('button', { name: 'Library', exact: true }).click();
  await expect(page).toHaveURL(/\/library\?space=/);
  await expect(library.getByRole('listitem', { name: 'study-notes.md', exact: true })).toBeVisible();
  await library.getByRole('button', { name: 'Refresh library', exact: true }).click();
  await expect(library.getByText('3 files', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test('library round trips retain autosaved editor, composer, fullscreen and the same PTY connection', async ({ page }, info) => {
  const data = seed(info);
  writeFileSync(join(data.root, 'projects', data.spaceId, 'library-navigation.rs'), '// saved library fixture');
  let sockets = 0, closed = 0;
  page.on('websocket', (socket) => {
    if (socket.url().includes('/api/terminal/socket')) { sockets++; socket.on('close', () => closed++); }
  });
  const url = `/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`;
  await page.goto(url);
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Project files', exact: true }).click();
  await page.getByRole('treeitem', { name: 'library-navigation.rs', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit library-navigation.rs', exact: true });
  const composer = page.getByRole('textbox', { name: 'Ask Agent', exact: true });
  await editor.fill('// unsaved library navigation'); await composer.fill('An unsent library question');
  await expect.poll(() => sockets).toBe(1);
  for (const fullscreen of [false, true]) {
    if (fullscreen) await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
    await capture(page, info, fullscreen ? 'fullscreen-entry' : 'workbench-entry');
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(editor).toBeHidden();
    await expect(page).toHaveURL(/\/library\?space=.*tab=unit/);
    await page.getByRole('region', { name: 'Library', exact: true }).getByRole('button', { name: 'Back', exact: true }).click();
    await expect(editor).toHaveText('// unsaved library navigation', { useInnerText: true });
    await expect(composer).toHaveValue('An unsent library question');
    await expect.poll(() => readFileSync(join(data.root, 'projects', data.spaceId, 'library-navigation.rs'), 'utf8')).toBe('// unsaved library navigation');
    await expect(page).toHaveURL(url);
    await expect(page.getByRole('textbox', { name: 'Local terminal input', exact: true })).toBeEnabled();
  }
  expect({ sockets, closed }).toEqual({ sockets: 1, closed: 0 });
});

test('direct library navigation handles outages and fits mobile and dark layouts with long filenames', async ({ page }, info) => {
  let outage = true;
  await page.route('**/api/library', (route) => outage ? route.fulfill({ status: 503, json: { code: 'LIBRARY_UNAVAILABLE' } }) : route.continue());
  await page.goto('/library');
  const library = page.getByRole('region', { name: 'Library', exact: true });
  await expect(library.getByRole('alert')).toContainText('The library is unavailable');
  outage = false; await library.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(library.getByRole('button', { name: 'Upload files', exact: true })).toBeEnabled();
  const name = `Reference material-${'long-filename'.repeat(12)}.custom`;
  await library.getByLabel('Choose material files', { exact: true }).setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from('Raw data') });
  await expect(library.getByRole('listitem', { name, exact: true })).toBeVisible();
  for (const [state, viewport, dark] of [
    ['mobile', { width: 390, height: 844 }, false],
    ['dark', { width: 1440, height: 1000 }, true],
  ] as const) {
    await page.setViewportSize(viewport);
    if (dark) await library.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
    expect(await library.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(library.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
    await capture(page, info, state);
  }
  await library.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page).toHaveURL('/');
  await expect(page.getByRole('textbox', { name: 'What would you like to learn?', exact: true })).toBeVisible();
});

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { seedWorkspaces } from '../seed-workspaces';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/settings/skills/leaderboard?*', (route) => route.fulfill({ json: {
    skills: [{ id: 'fixture/repo/browse-fixture', source: 'fixture/repo', skillId: 'browse-fixture', name: 'browse-fixture', installs: 93 }],
    page: 0, hasMore: false, total: 1,
  } }));
});

test('Skills discovery installs a real bundle, preserves drafts and manages updates, resources and uninstall', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const source = join(seed.root, 'catalog-fixture', 'reviewing-arrays');
  mkdirSync(join(source, 'reference'), { recursive: true });
  const original = '---\nname: reviewing-arrays\ndescription: Explain array indexing when reviewing learner code.\n---\nRead reference/indexing.md before explaining an index.';
  writeFileSync(join(source, 'SKILL.md'), original);
  writeFileSync(join(source, 'reference/indexing.md'), 'Use index 3 for the fourth array element.');
  const catalog = { id: 'fixture/teaching-skills/reviewing-arrays', source, skillId: 'reviewing-arrays', name: 'reviewing-arrays', installs: 1379 };
  let outage = true;
  await page.route('**/api/settings/skills/search?*', async (route) => {
    expect(new URL(route.request().url()).searchParams.get('q')).toBe('array');
    await route.fulfill({ status: outage ? 503 : 200, json: outage ? { code: 'SKILL_SEARCH_UNAVAILABLE' } : { skills: [catalog] } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(settings.getByRole('tab', { name: /^Installed/ })).toHaveAttribute('aria-selected', 'true');
  const installedTab = (await settings.getByRole('tab', { name: /^Installed/ }).boundingBox())!;
  const discoveryTab = (await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).boundingBox())!;
  expect(discoveryTab.y).toBe(installedTab.y);
  expect(discoveryTab.x).toBeGreaterThan(installedTab.x);
  await expect(settings.getByRole('textbox', { name: /path/i })).toHaveCount(0);
  await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).click();
  await settings.getByRole('textbox', { name: 'Search skills.sh', exact: true }).fill('array');
  await settings.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(settings.getByRole('alert')).toContainText('Unable to search skills.sh right now. Try again.');
  await expect(settings.getByText('No related skills found', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/skills-search-error-${info.project.name}.png`, animations: 'disabled' });
  outage = false;
  await settings.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'reviewing-arrays', exact: true })).toBeVisible();
  await expect(settings.getByLabel('1,379 installs', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Install reviewing-arrays', exact: true }).click();
  // A market skill arrives switched off: the learner reads it first and presses Enable.
  const reading = page.getByRole('dialog', { name: 'reviewing-arrays', exact: true });
  await expect(reading.getByText('This skill is installed but off. Read it, then enable it.', { exact: true })).toBeVisible();
  await expect(reading.getByLabel('Skill file content', { exact: true })).toContainText('Read reference/indexing.md before explaining an index.');
  await reading.getByRole('combobox', { name: 'Skill file', exact: true }).click();
  await expect(page.getByRole('option', { name: 'reference/indexing.md', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.screenshot({ path: `artifacts/skills-market-read-before-enable-${info.project.name}.png`, animations: 'disabled' });
  await reading.getByRole('button', { name: 'Enable skill', exact: true }).click();
  await expect(reading).toHaveCount(0);
  await expect(settings.getByText('Installed', { exact: true }).last()).toBeVisible();
  await expect(settings.getByRole('button', { name: 'Install reviewing-arrays', exact: true })).toHaveCount(0);
  const installedFile = join(seed.root, 'skills/reviewing-arrays/SKILL.md');
  expect(readFileSync(installedFile, 'utf8')).toBe(original);
  expect(readFileSync(join(seed.root, 'skills/reviewing-arrays/reference/indexing.md'), 'utf8')).toBe('Use index 3 for the fourth array element.');
  await settings.getByRole('tab', { name: /^Installed/ }).click();
  const row = settings.getByRole('listitem', { name: 'reviewing-arrays', exact: true });
  await expect(row.getByRole('switch', { name: 'Enable reviewing-arrays', exact: true })).toBeChecked();
  const actions = row.getByRole('button', { name: 'Manage reviewing-arrays', exact: true });
  expect((await actions.boundingBox())!.x).toBeLessThan((await row.getByRole('switch').boundingBox())!.x);
  await page.screenshot({ path: `artifacts/skills-installed-light-${info.project.name}.png`, animations: 'disabled' });
  await actions.click();
  await page.getByRole('menuitem', { name: 'View details', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Skill file content', { exact: true })).toContainText(original);
  await dialog.getByRole('combobox', { name: 'Skill file', exact: true }).click();
  await page.getByRole('option', { name: 'reference/indexing.md', exact: true }).click();
  await expect(dialog.getByLabel('Skill file content', { exact: true })).toHaveText('Use index 3 for the fourth array element.');
  await page.screenshot({ path: `artifacts/skills-resource-${info.project.name}.png`, animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(actions).toBeFocused();
  writeFileSync(join(source, 'reference/indexing.md'), 'An updated upstream example uses index 5.');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Check for updates', exact: true }).click();
  await expect(dialog.getByText('New version available', { exact: true })).toBeVisible();
  expect(readFileSync(join(seed.root, 'skills/reviewing-arrays/reference/indexing.md'), 'utf8')).toBe('Use index 3 for the fourth array element.');
  await dialog.getByRole('button', { name: 'Update skill', exact: true }).click();
  await expect(dialog.getByText('Up to date', { exact: true })).toBeVisible();
  expect(readFileSync(join(seed.root, 'skills/reviewing-arrays/reference/indexing.md'), 'utf8')).toBe('An updated upstream example uses index 5.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  writeFileSync(installedFile, `${original}\nKeep my local instruction.`);
  writeFileSync(join(source, 'reference/indexing.md'), 'Next upstream update.');
  await actions.click();
  await page.getByRole('menuitem', { name: 'Check for updates', exact: true }).click();
  await expect(dialog.getByText('Local changes detected. Updating will not overwrite these files.', { exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Update skill', exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/skills-modified-mobile-${info.project.name}.png`, animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await row.getByRole('switch', { name: 'Enable reviewing-arrays', exact: true }).click();
  await expect(row.getByRole('switch', { name: 'Enable reviewing-arrays', exact: true })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/skills-installed-dark-mobile-${info.project.name}.png`, animations: 'disabled' });
  await settings.getByRole('button', { name: 'Install from link', exact: true }).click();
  const link = dialog.getByLabel('Source link', { exact: true });
  await link.fill('--global');
  await dialog.getByRole('button', { name: 'Install skill', exact: true }).click();
  await expect(dialog.getByText('Enter a skills.sh link, an HTTPS repository link, or owner/repo.', { exact: true })).toBeVisible();
  await expect(link).toHaveValue('--global');
  await link.fill('https://skills.sh/example/repo/reviewing-code');
  await page.screenshot({ path: `artifacts/skills-link-mobile-${info.project.name}.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await expect(settings.getByRole('button', { name: 'Install from link', exact: true })).toBeFocused();
  // Settings own a URL, so a reload stays on the settings page.
  await page.reload();
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(row.getByRole('switch', { name: 'Enable reviewing-arrays', exact: true })).not.toBeChecked();
  await actions.click();
  await page.getByRole('menuitem', { name: 'Uninstall', exact: true }).click();
  await dialog.getByRole('button', { name: 'Uninstall skill', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0); expect(existsSync(installedFile)).toBe(false);
  expect(readFileSync(join(source, 'SKILL.md'), 'utf8')).toBe(original);
  await settings.getByRole('button', { name: 'Import local directory', exact: true }).click();
  await dialog.getByLabel('Directory or SKILL.md path', { exact: true }).fill(source);
  await dialog.getByRole('button', { name: 'Add directory', exact: true }).click();
  await expect(row.getByText('Local directory', { exact: true })).toBeVisible();
  await actions.click(); await page.getByRole('menuitem', { name: 'Remove', exact: true }).click();
  await expect(dialog.getByText('Only the application\'s reference is removed. The original files are kept.', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove reference', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0); expect(existsSync(join(source, 'SKILL.md'))).toBe(true);
});

test('late skill search responses cannot replace results for a newer query', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done });
  let firstReceived!: () => void;
  const started = new Promise<void>((done) => { firstReceived = done });
  await page.route('**/api/settings/skills/search?*', async (route) => {
    const q = new URL(route.request().url()).searchParams.get('q');
    if (q === 'old') { firstReceived(); await gate; }
    await route.fulfill({ json: { skills: [{ id: `source/repo/${q}`, source: 'source/repo', skillId: q, name: q, installs: 31 }] } });
  });
  await page.goto('/'); await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).click();
  const query = settings.getByRole('textbox', { name: 'Search skills.sh', exact: true });
  await query.fill('old'); await settings.getByRole('button', { name: 'Search', exact: true }).click(); await started;
  await query.fill('new'); await settings.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'new', exact: true })).toBeVisible();
  const received = page.waitForResponse((response) => new URL(response.url()).searchParams.get('q') === 'old');
  release(); await received;
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(settings.getByRole('heading', { name: 'new', exact: true })).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'old', exact: true })).toHaveCount(0);
});

test('single Markdown references select their actual filename and recover a failed details request', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const directory = join(seed.root, 'single-reference'); mkdirSync(directory);
  const filePath = join(directory, 'conditions.md');
  writeFileSync(filePath, '---\nname: explaining-conditions\ndescription: Explain conditions when reviewing branch decisions.\n---\nCompare 7 with the threshold 5.');
  await page.goto('/'); await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await settings.getByRole('button', { name: 'Import local directory', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Directory or SKILL.md path', { exact: true }).fill(filePath);
  await dialog.getByRole('button', { name: 'Add directory', exact: true }).click();
  let unavailable = true;
  const detailsUrl = '**/api/settings/skills/details?*';
  await page.route(detailsUrl, (route) => unavailable ? route.fulfill({ status: 503, json: { code: 'SKILL_NOT_LOADABLE' } }) : route.continue());
  await settings.getByRole('button', { name: 'Manage explaining-conditions', exact: true }).click();
  await page.getByRole('menuitem', { name: 'View details', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('No loadable SKILL.md was found');
  unavailable = false;
  await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(dialog.getByRole('combobox', { name: 'Skill file', exact: true })).toContainText('conditions.md');
  await expect(dialog.getByLabel('Skill file content', { exact: true })).toContainText('Compare 7 with the threshold 5.');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  if (info.project.name === 'development') {
    // Strict Mode starts a second initial read. A late failure from the first must not replace its success.
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.unroute(detailsUrl);
    let first = true, release!: () => void;
    const gate = new Promise<void>((done) => { release = done });
    await page.route(detailsUrl, async (route) => {
      if (!first) return route.continue();
      first = false; await gate;
      await route.fulfill({ status: 503, json: { code: 'SKILL_NOT_LOADABLE' } });
    });
    await settings.getByRole('button', { name: 'Manage explaining-conditions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'View details', exact: true }).click();
    await expect(dialog.getByLabel('Skill file content', { exact: true })).toContainText('Compare 7 with the threshold 5.');
    const response = page.waitForResponse((response) => response.url().includes('/settings/skills/details?') && response.status() === 503);
    release(); await response;
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect(dialog.getByRole('alert')).toHaveCount(0);
  }
});

test('market loads rankings without a query, retains rows on pagination failure and ignores late board responses', async ({ page }, info) => {
  const skill = (name: string, installs: number, change?: number) => ({ id: `source/repo/${name}`, source: 'source/repo', skillId: name, name, installs, ...(change === undefined ? {} : { change }) });
  let paginationOutage = true, release!: () => void, started!: () => void;
  const gate = new Promise<void>((done) => { release = done }), received = new Promise<void>((done) => { started = done });
  await page.route('**/api/settings/skills/leaderboard?*', async (route) => {
    const url = new URL(route.request().url()), view = url.searchParams.get('view'), pageNumber = Number(url.searchParams.get('page'));
    if (view === 'trending') { started(); await gate; }
    if (pageNumber && paginationOutage) return route.fulfill({ status: 503, json: { code: 'SKILL_LEADERBOARD_UNAVAILABLE' } });
    const skills = view === 'hot' ? [skill('growth-first', 81, 47), skill('volume-second', 206, -8)] : view === 'trending' ? [skill('late-trending', 375)] : pageNumber ? [skill('page-two', 137)] : [skill('all-time-first', 2379), skill('all-time-second', 701)];
    await route.fulfill({ json: { skills, page: pageNumber, hasMore: view === 'all-time' && !pageNumber, total: 3 } });
  });
  await page.route('**/api/settings/skills/search?*', (route) => route.fulfill({ json: { skills: [] } }));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/'); await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(settings.getByRole('button', { name: 'Discover skills', exact: true })).toHaveCount(0);
  for (const name of ['Install from link', 'Import local directory']) await expect(settings.getByRole('button', { name, exact: true })).toHaveCount(1);
  await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: 'Search skills.sh', exact: true })).toHaveValue('');
  await expect(settings.getByRole('heading', { name: 'all-time-first', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(settings.getByRole('alert')).toContainText('Unable to read the skills.sh leaderboard right now');
  await expect(settings.getByRole('heading', { name: 'all-time-first', exact: true })).toBeVisible();
  paginationOutage = false; await settings.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(settings.getByRole('row', { name: 'page-two', exact: true }).getByRole('cell').first()).toHaveText('3');
  await expect(settings.getByRole('button', { name: 'Load more', exact: true })).toHaveCount(0);
  await settings.getByRole('tab', { name: 'Trending (24h)', exact: true }).click(); await received;
  await settings.getByRole('tab', { name: 'Hot', exact: true }).click();
  await expect(settings.getByRole('table')).toHaveAccessibleName('Hot skill leaderboard');
  await expect(settings.getByRole('row', { name: 'growth-first', exact: true }).getByRole('cell').first()).toHaveText('1');
  await expect(settings.getByLabel('Change from the same hour yesterday').first()).toHaveText('+47');
  await expect(settings.getByLabel('Change from the same hour yesterday').last()).toHaveText('-8');
  const response = page.waitForResponse((response) => new URL(response.url()).searchParams.get('view') === 'trending');
  release(); await response;
  await expect(settings.getByRole('heading', { name: 'late-trending', exact: true })).toHaveCount(0);
  const hot = settings.getByRole('tab', { name: 'Hot', exact: true });
  expect(await hot.evaluate((el) => { const style = getComputedStyle(el, '::after'); return parseFloat(style.width) > parseFloat(style.height) && parseFloat(style.height) === 2 })).toBe(true);
  await page.screenshot({ path: `artifacts/skills-market-hot-${info.project.name}.png`, animations: 'disabled' });
  const query = settings.getByRole('textbox', { name: 'Search skills.sh', exact: true });
  await query.fill('no-match'); await settings.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(settings.getByText('No related skills found', { exact: true })).toBeVisible();
  await expect(settings.getByRole('heading', { name: 'growth-first', exact: true })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'growth-first', exact: true })).toBeVisible();
});

test('market installs by skill identifier and fits light/dark desktop and mobile with category navigation intact', async ({ page }, info) => {
  const entries = [ ['find-skills', 'vercel-labs/skills', 3704225], ['grill-me', 'mattpocock/skills', 1285831],
    ['react-best-practices', 'vercel-labs/agent-skills', 992731], ['ui-taste', 'uizze.sh', 362302], ['web-design-guidelines', 'vercel-labs/agent-skills', 337011],
    ['frontend-design', 'anthropics/skills', 294853], ['skill-creator', 'anthropics/skills', 231875] ] as const;
  const skills = entries.map(([name, source, installs]) => ({ id: `${source}/${name}`, name, source, installs, skillId: name === 'ui-taste' ? 'stable-skill-id' : name }));
  await page.route('**/api/settings/skills/leaderboard?*', (route) => route.fulfill({ json: { skills, page: 0, hasMore: false, total: skills.length } }));
  let installationOutage = true;
  await page.route('**/api/settings/skills/install', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ source: 'uizze.sh', skill: 'stable-skill-id', enabled: false });
    if (installationOutage) return route.fulfill({ status: 503, json: { code: 'SKILL_ACQUISITION_FAILED' } });
    await route.fulfill({ status: 201, json: { directory: '/fixture/skills', configuration: { paths: [], disabled: [], excluded: [] }, diagnostics: [], skills: [{
      name: 'stable-skill-id', description: 'Fixture', enabled: false, automatic: true, filePath: '/fixture/skills/stable-skill-id/SKILL.md',
      installation: { source: 'https://uizze.sh/', skill: 'stable-skill-id', ref: null, upstreamHash: null, cliVersion: '1.7.0', contentHash: 'fixture' },
    }] } });
  });
  await page.goto('/'); await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click(); await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'ui-taste', exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Install ui-taste', exact: true }).click();
  await expect(settings.getByRole('row', { name: 'ui-taste', exact: true }).getByRole('alert')).toHaveText('Unable to get this skill. Check the source and skill name, then try again.');
  await page.screenshot({ path: `artifacts/skills-market-install-failure-${info.project.name}.png`, animations: 'disabled' });
  await page.route('**/api/settings/skills/details?*', (route) => route.fulfill({ json: { name: 'stable-skill-id', filePath: '/fixture/skills/stable-skill-id/SKILL.md',
    installation: null, files: ['SKILL.md'], content: 'Fixture instructions.' } }));
  installationOutage = false; await settings.getByRole('button', { name: 'Install ui-taste', exact: true }).click();
  // Closing the details dialog without enabling leaves the skill installed and off.
  const reading = page.getByRole('dialog', { name: 'stable-skill-id', exact: true });
  await expect(reading.getByLabel('Skill file content', { exact: true })).toHaveText('Fixture instructions.');
  await reading.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(reading).toHaveCount(0);
  await expect(settings.getByRole('row', { name: 'ui-taste', exact: true })).toContainText('Installed');
  await settings.getByRole('tab', { name: /^Installed/ }).click();
  await expect(settings.getByRole('switch', { name: 'Enable stable-skill-id', exact: true })).not.toBeChecked();
  await settings.getByRole('tab', { name: 'Skill marketplace', exact: true }).click();
  await expect(settings.getByRole('row', { name: 'ui-taste', exact: true }).getByRole('alert')).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Install ui-taste', exact: true })).toHaveCount(0);
  for (const size of [{ name: 'desktop', width: 1440, height: 1000 }, { name: 'mobile', width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    for (const theme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: theme });
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));
      for (const category of ['Model configuration', 'MCP', 'Skills']) await expect(settings.getByRole('tab', { name: category, exact: true })).toBeVisible();
      expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      expect(await settings.getByRole('table').evaluate((el) => el.getBoundingClientRect().right <= innerWidth)).toBe(true);
      await page.screenshot({ path: `artifacts/skills-market-${size.name}-${theme}-${info.project.name}.png`, animations: 'disabled' });
    }
  }
});

test('a skill installed from a link arrives switched off and opens for reading, while a local import stays on', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const skill = (name: string) => {
    const folder = join(seed.root, 'link-fixture', name); mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), `---\nname: ${name}\ndescription: Fixture for the link form.\n---\nRead this before it runs.`);
    return folder;
  };
  const linked = skill('linked-skill'), imported = skill('imported-skill');
  const bodies: unknown[] = [];
  await page.route('**/api/settings/skills/install', (route) => { bodies.push(route.request().postDataJSON()); return route.fallback(); });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await settings.getByRole('button', { name: 'Install from link', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Source link', { exact: true }).fill(linked);
  await form.getByRole('button', { name: 'Install skill', exact: true }).click();
  await expect.poll(() => bodies).toEqual([{ source: linked, enabled: false }]);
  const reading = page.getByRole('dialog', { name: 'linked-skill', exact: true });
  await expect(reading.getByText('This skill is installed but off. Read it, then enable it.', { exact: true })).toBeVisible();
  await expect(reading.getByLabel('Skill file content', { exact: true })).toContainText('Read this before it runs.');
  await reading.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(settings.getByRole('switch', { name: 'Enable linked-skill', exact: true })).not.toBeChecked();
  // Importing the learner's own local folder is only a reference and stays enabled.
  await settings.getByRole('button', { name: 'Import local directory', exact: true }).click();
  await form.getByLabel('Directory or SKILL.md path', { exact: true }).fill(imported);
  await form.getByRole('button', { name: 'Add directory', exact: true }).click();
  await expect(settings.getByRole('switch', { name: 'Enable imported-skill', exact: true })).toBeChecked();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type TestInfo } from '@playwright/test';
import type { LoginSession, ModelSelection, ModelSettings, ModelSummary } from '../../packages/contracts/src/settings';
import type { seedWorkspaces } from '../seed-workspaces';

const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;

for (const [name, viewport] of [
  ['desktop', { width: 1440, height: 1000 }],
  ['tablet', { width: 820, height: 1180 }],
  ['mobile', { width: 390, height: 844 }],
] as const) {
  test(`model settings load, fit ${name} and restore the saved selection`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    // Seed only this disposable server, without logging in or making model requests.
    const status = await page.evaluate(async () => {
      const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
      return (await fetch('/api/settings/model', { method: 'POST', headers: { 'X-RMHTC-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: 'openrouter', model: 'stealth/space-bunny-alpha', thinkingLevel: 'low' }) })).status;
    });
    expect(status).toBe(200);
    const homeInput = page.getByRole('textbox', { name: 'What would you like to learn?', exact: true });
    await homeInput.fill('Keep the unsent learning requirement');
    await page.getByRole('button', { name: 'Application settings', exact: true }).click();
    const settingsPage = page.getByRole('region', { name: 'Application settings', exact: true });
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(homeInput).toBeHidden();
    await expect(settingsPage.getByLabel('Provider', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('OpenRouter');
    await expect(settingsPage.getByLabel('Reasoning effort', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('Low');
    await expect(settingsPage.getByLabel('Model', { exact: true })).toHaveText('Space Bunny Alpha');
    await expect.poll(() => settingsPage.boundingBox()).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    expect(await settingsPage.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(settingsPage.getByRole('tablist')).toHaveAttribute('data-orientation', viewport.width >= 768 ? 'vertical' : 'horizontal');
    await settingsPage.getByRole('tab', { name: 'Model configuration', exact: true }).focus();
    await page.keyboard.press(viewport.width >= 768 ? 'ArrowDown' : 'ArrowRight');
    await expect(settingsPage.getByRole('tab', { name: 'MCP', exact: true })).toBeFocused();
    await settingsPage.getByRole('tab', { name: 'Model configuration', exact: true }).click();
    await settingsPage.getByLabel('Provider', { exact: true }).click();
    const providerOption = page.locator('[data-slot="select-content"]').getByRole('option', { name: /OpenRouter/ });
    await expect(providerOption).toBeVisible();
    await providerOption.click();
    await settingsPage.getByLabel('Model', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Search models', exact: true }).fill('space-bunny');
    const popup = page.locator('[data-slot="combobox-content"]');
    const modelOption = popup.getByRole('option').filter({ hasText: 'stealth/space-bunny-alpha' });
    await expect(modelOption).toBeVisible();
    expect(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/settings-search-${name}-${info.project.name}.png`, animations: 'disabled' });
    await modelOption.click();
    await settingsPage.getByLabel('Reasoning effort', { exact: true }).click();
    await page.getByRole('option', { name: 'High', exact: true }).click();
    // Categories must not discard an unsaved model choice or show the model form in a placeholder.
    for (const category of ['MCP', 'Skills']) {
      const tab = settingsPage.getByRole('tab', { name: category, exact: true });
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      const panel = settingsPage.getByRole('tabpanel', { name: category, exact: true });
      await expect(panel.getByRole('button', { name: category === 'MCP' ? 'Add MCP Server' : 'Import local directory', exact: true })).toBeVisible();
      await expect(settingsPage.getByLabel('Provider', { exact: true })).toBeHidden();
      await page.screenshot({ path: `artifacts/settings-${category.toLowerCase()}-${name}-${info.project.name}.png`, animations: 'disabled' });
    }
    await settingsPage.getByRole('tab', { name: 'Model configuration', exact: true }).click();
    await expect(settingsPage.getByLabel('Reasoning effort', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('High');
    await expect(settingsPage.getByRole('button', { name: 'Save selection', exact: true })).toBeEnabled();
    await settingsPage.getByRole('button', { name: 'Save selection', exact: true }).click();
    await expect(settingsPage.getByRole('button', { name: 'Save selection', exact: true })).toBeDisabled();
    await settingsPage.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(homeInput).toHaveValue('Keep the unsent learning requirement');
    await expect(page.getByRole('button', { name: 'Application settings', exact: true })).toBeFocused();
    await page.reload();
    await page.getByRole('button', { name: 'Application settings', exact: true }).click();
    await expect(settingsPage.getByLabel('Provider', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('OpenRouter');
    await expect(settingsPage.getByLabel('Reasoning effort', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('High');
    await expect(settingsPage.getByLabel('Model', { exact: true })).toHaveText('Space Bunny Alpha');
    const oauth = settingsPage.getByRole('button', { name: 'Sign in with OpenRouter', exact: true });
    // Center the control rather than measuring Chromium's fractional-pixel nearest-edge scroll.
    await oauth.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    expect((await oauth.boundingBox())!.y + (await oauth.boundingBox())!.height).toBeLessThanOrEqual(viewport.height);
    expect((await settingsPage.getByRole('heading', { name: 'Settings', exact: true }).boundingBox())!.y).toBeLessThan(64);
    await settingsPage.getByRole('tabpanel', { name: 'Model configuration', exact: true }).evaluate((el) => el.scrollTo(0, 0));
    await page.screenshot({ path: `artifacts/settings-page-${name}-${info.project.name}.png`, animations: 'disabled' });
    expect(errors).toEqual([]);
  });
}

test('model search separates queries from selection and fits one card in both themes and narrow screens', async ({ page }, info) => {
  const errors: string[] = [], writes: ModelSelection[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const settings: ModelSettings = {
    selection: { provider: 'synthetic', model: 'vendor/reasoner-v2', thinkingLevel: 'high' }, ready: true, issue: null,
    providers: [
      { id: 'synthetic', name: 'Synthetic Provider', models: 3, stored: 'api_key', configured: { type: 'api_key' },
        auth: { apiKey: { name: 'Fixture key', login: true }, oauth: { name: 'Synthetic', label: 'Sign in to Synthetic', subscription: false } } },
      { id: 'other', name: 'Other Provider', models: 1, stored: null, configured: null, auth: { apiKey: { name: 'Other key', login: true } } },
    ],
  };
  const catalogs: Record<string, ModelSummary[]> = {
    synthetic: [
      { id: 'vendor/reasoner-v2', name: 'Atlas Reasoner', reasoning: true, thinkingLevels: ['low', 'high'], contextWindow: 128000, maxTokens: 8192, input: ['text', 'image'] },
      { id: 'vendor/plain-v3', name: 'Swift Chat', reasoning: false, thinkingLevels: ['off'], contextWindow: 32000, maxTokens: 4096, input: ['text'] },
      { id: 'vendor/vision-v1', name: 'Atlas Vision', reasoning: true, thinkingLevels: ['medium'], contextWindow: 64000, maxTokens: 4096, input: ['text', 'image'] },
    ],
    other: [{ id: 'other-v4', name: 'Other Model', reasoning: false, thinkingLevels: [], contextWindow: 48000, maxTokens: 2048, input: ['text'] }],
  };
  await page.route('**/api/settings/model', (route) => {
    if (route.request().method() === 'POST') {
      const selection = route.request().postDataJSON() as ModelSelection;
      writes.push(selection); settings.selection = selection;
    }
    return route.fulfill({ json: settings });
  });
  await page.route('**/api/settings/providers/*/models', (route) => {
    const provider = new URL(route.request().url()).pathname.split('/')[4]!;
    return route.fulfill({ json: catalogs[provider] });
  });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Application settings', exact: true });
  const panel = region.getByRole('tabpanel', { name: 'Model configuration', exact: true });
  const picker = panel.getByLabel('Model', { exact: true });
  const save = panel.getByRole('button', { name: 'Save selection', exact: true });
  const popup = page.locator('[data-slot="combobox-content"]');
  const search = page.getByRole('combobox', { name: 'Search models', exact: true });
  await expect(picker).toHaveText('Atlas Reasoner');
  await expect(save).toBeDisabled();
  await expect(panel.locator('[data-slot="card"]')).toHaveCount(1);
  await expect(panel.getByText('The teaching model is ready', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('128k context', { exact: true })).toHaveCount(1);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `artifacts/model-settings-a-default-${info.project.name}.png`, animations: 'disabled' });
  await picker.focus(); await page.keyboard.press('Enter');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('');
  await search.fill('  aTLas  ');
  await expect(popup.getByRole('option')).toHaveText(['Atlas Reasonervendor/reasoner-v2', 'Atlas Visionvendor/vision-v1']);
  await search.fill('  PLAIN-v3  ');
  await expect(popup.getByRole('option')).toHaveText(['Swift Chatvendor/plain-v3']);
  await search.fill('no-such-model');
  await expect(popup.getByText('No matching models.', { exact: true })).toBeVisible();
  await expect(popup.getByRole('option')).toHaveCount(0);
  await search.press('Escape');
  await expect(picker).toBeFocused();
  await expect(picker).toHaveText('Atlas Reasoner');
  await expect(save).toBeDisabled();
  await picker.click();
  await expect(search).toHaveValue('');
  await expect(popup.getByRole('option')).toHaveCount(3);
  await search.fill('plain-v3');
  await expect(popup.getByRole('option')).toHaveAttribute('data-highlighted', '');
  await search.press('Enter');
  await expect(picker).toHaveText('Swift Chat');
  await expect(panel.getByLabel('Reasoning effort', { exact: true }).locator('[data-slot="select-value"]')).toHaveText('Off');
  await expect(panel.getByText('There are unsaved changes', { exact: true })).toBeVisible();
  await expect(save).toBeEnabled();
  // Re-open search without losing the dirty selection; all three controls must share their right column.
  for (const [device, width, height, theme] of [
    ['desktop-light', 1440, 1000, 'light'], ['desktop-dark', 1440, 1000, 'dark'],
    ['mobile-dark', 390, 844, 'dark'], ['mobile-light', 390, 844, 'light'], ['narrow-light', 320, 780, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await panel.locator('[data-slot="card-footer"]').evaluate((element) =>
      getComputedStyle(element).backgroundColor === getComputedStyle(element.closest('[data-slot="card"]')!).backgroundColor)).toBe(true);
    if (width === 1440) {
      const controls = await Promise.all(['Provider', 'Model', 'Reasoning effort'].map((name) => panel.getByLabel(name, { exact: true }).boundingBox()));
      expect(controls.map((bounds) => [bounds!.x, bounds!.width, bounds!.height])).toEqual(Array(3).fill([controls[0]!.x, controls[0]!.width, 40]));
      const labels = await panel.locator('label').all();
      for (const [index, label] of labels.entries()) {
        const bounds = (await label.boundingBox())!;
        expect(bounds.y + bounds.height).toBeLessThanOrEqual(controls[index]!.y + controls[index]!.height);
      }
    }
    await region.getByRole('heading', { name: 'Settings', exact: true }).focus();
    await page.screenshot({ path: `artifacts/model-settings-a-${device}-${info.project.name}.png`, animations: 'disabled' });
    await picker.click(); await expect(search).toHaveValue('');
    await search.fill('atlas');
    await expect(popup.getByRole('option')).toHaveCount(2);
    expect(await popup.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const bounds = (await popup.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `artifacts/model-settings-a-search-${device}-${info.project.name}.png`, animations: 'disabled' });
    await search.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(picker).toHaveText('Swift Chat'); await expect(save).toBeEnabled();
  }
  await save.click(); await expect(save).toBeDisabled();
  expect(writes).toEqual([{ provider: 'synthetic', model: 'vendor/plain-v3', thinkingLevel: 'off' }]);
  await panel.getByLabel('Provider', { exact: true }).click();
  await page.getByRole('option', { name: /Other Provider/ }).click();
  await expect(picker).toHaveText('Search and choose a model');
  await expect(save).toBeDisabled();
  await expect(panel.getByText('No credentials configured', { exact: true })).toBeVisible();
  await picker.click(); await expect(search).toHaveValue('');
  await expect(popup.getByRole('option')).toHaveText(['Other Modelother-v4']);
  await popup.getByRole('option').click();
  await expect(panel.getByLabel('Reasoning effort', { exact: true })).toHaveCount(0);
  await expect(save).toBeEnabled();
  expect(writes).toHaveLength(1); expect(errors).toEqual([]);
});

test('filtering a long model catalog reveals the first match without selecting it', async ({ page }) => {
  const models: ModelSummary[] = Array.from({ length: 24 }, (_, index) => ({
    id: `catalog/${index + 1}`, name: `Catalog Model ${String(index + 1).padStart(2, '0')}`,
    reasoning: false, thinkingLevels: ['off'], contextWindow: 32000, maxTokens: 4096, input: ['text'],
  }));
  const settings: ModelSettings = {
    selection: { provider: 'synthetic', model: 'catalog/24', thinkingLevel: 'off' }, ready: true, issue: null,
    providers: [{ id: 'synthetic', name: 'Synthetic Provider', models: 24, stored: null, configured: { type: 'api_key' }, auth: {} }],
  };
  await page.route('**/api/settings/model', (route) => {
    expect(route.request().method()).toBe('GET');
    return route.fulfill({ json: settings });
  });
  await page.route('**/api/settings/providers/synthetic/models', (route) => route.fulfill({ json: models }));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'Model configuration', exact: true });
  const picker = panel.getByLabel('Model', { exact: true });
  await expect(picker).toHaveText('Catalog Model 24');
  await picker.click();
  const popup = page.locator('[data-slot="combobox-content"]');
  await expect(popup.getByRole('option').last()).toBeInViewport({ ratio: 1 });
  const search = page.getByRole('combobox', { name: 'Search models', exact: true });
  await search.fill('  CATALOG  ');
  await expect(popup.getByRole('option')).toHaveCount(24);
  await expect(popup.getByRole('option').first()).toBeInViewport({ ratio: 1 });
  await expect(popup.getByRole('option').first()).toHaveAttribute('data-highlighted', '');
  await search.press('Escape');
  await expect(picker).toHaveText('Catalog Model 24');
  await expect(panel.getByRole('button', { name: 'Save selection', exact: true })).toBeDisabled();
});

test('rejected ChatGPT credentials show reconnection instead of configured, and login clears the issue', async ({ page }, info) => {
  const issue = { code: 'MODEL_OAUTH_REAUTH_REQUIRED', params: { provider: 'ChatGPT' } } as const;
  const settings: ModelSettings = {
    selection: { provider: 'openai', model: 'gpt-6.1-sol', thinkingLevel: 'high' }, ready: false, issue,
    providers: [{ id: 'openai', name: 'OpenAI', models: 1, stored: 'oauth', configured: { type: 'oauth', source: 'OAuth' }, issue,
      auth: { oauth: { name: 'OpenAI (ChatGPT subscription)', label: 'Sign in with ChatGPT', subscription: true } } }],
  };
  const models: ModelSummary[] = [{ id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', reasoning: true, thinkingLevels: ['high'], contextWindow: 128000, maxTokens: 8192, input: ['text'] }];
  const login: LoginSession = { id: '00000000-0000-4000-8000-000000000003', providerId: 'openai', type: 'oauth', state: 'succeeded', events: [], error: null, prompt: null };
  await page.route('**/api/settings/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/settings/model') return route.fulfill({ json: settings });
    if (path.endsWith('/models')) return route.fulfill({ json: models });
    if (path.endsWith('/login') && route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ type: 'oauth' });
      settings.ready = true; settings.issue = null; delete settings.providers[0]!.issue;
      return route.fulfill({ json: login });
    }
    if (path.endsWith(`/login/${login.id}`)) return route.fulfill({ json: login });
    return route.fulfill({ status: 404, json: { error: 'Unexpected settings request' } });
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const panel = page.getByRole('tabpanel', { name: 'Model configuration', exact: true });
  await expect(panel.getByText('Your ChatGPT sign-in has expired. Sign in again in the app settings.', { exact: true })).toBeVisible();
  await expect(panel.getByText('Sign in again', { exact: true })).toBeVisible();
  await expect(panel.getByText('Configured · OAuth', { exact: true })).toHaveCount(0);
  await panel.screenshot({ path: `artifacts/oauth-settings-rejected-${info.project.name}.png`, animations: 'disabled' });
  await panel.getByRole('button', { name: 'Sign in with ChatGPT', exact: true }).click();
  await expect(panel.getByText('Sign in again', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('Your ChatGPT sign-in has expired. Sign in again in the app settings.', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('Configured · OAuth', { exact: true })).toBeVisible();
  await panel.screenshot({ path: `artifacts/oauth-settings-recovered-${info.project.name}.png`, animations: 'disabled' });
});

test('settings cancellation waits for its terminal state and credential removal uses POST', async ({ page }, info) => {
  let cancelled = false;
  const methods: string[] = [];
  const settings: ModelSettings = {
    selection: { provider: 'synthetic', model: 'fixture-v1', thinkingLevel: 'high' }, ready: true, issue: null,
    providers: [{ id: 'synthetic', name: 'Synthetic Provider', models: 1, stored: 'api_key', configured: { type: 'api_key' }, auth: { apiKey: { name: 'Fixture key', login: true } } }],
  };
  const models: ModelSummary[] = [{ id: 'fixture-v1', name: 'Fixture Model', reasoning: true, thinkingLevels: ['high'], contextWindow: 128000, maxTokens: 8192, input: ['text'] }];
  const login: LoginSession = { id: '00000000-0000-4000-8000-000000000001', providerId: 'synthetic', type: 'api_key', state: 'running', events: [], error: null,
    prompt: { id: '00000000-0000-4000-8000-000000000002', type: 'secret', message: 'Enter a synthetic key.' } };
  await page.route('**/api/settings/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const method = route.request().method();
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === '/api/settings/model' && method === 'GET') return json(settings);
    if (path.endsWith('/models') && method === 'GET') return json(models);
    if (path.endsWith('/login') && method === 'POST') { cancelled = false; return json(login); }
    if (path.endsWith('/cancel')) {
      methods.push(`${method} cancel`);
      if (method !== 'POST') return route.fulfill({ status: 405, json: { error: 'POST required' } });
      cancelled = true;
      // The real service can acknowledge abort before the login promise settles.
      return json(login);
    }
    if (path.endsWith(`/login/${login.id}`) && method === 'GET') return json(cancelled ? { ...login, state: 'cancelled', prompt: null } : login);
    if (path.endsWith('/logout')) {
      methods.push(`${method} logout`);
      if (method !== 'POST') return route.fulfill({ status: 405, json: { error: 'POST required' } });
      settings.providers[0]!.stored = null; settings.providers[0]!.configured = null;
      settings.ready = false; settings.issue = { code: 'MODEL_CREDENTIALS_MISSING' };
      return json(settings);
    }
    return route.fulfill({ status: 404, json: { error: 'Unexpected settings request' } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settingsPage = page.getByRole('region', { name: 'Application settings', exact: true });
  await settingsPage.getByRole('button', { name: 'Enter API Key', exact: true }).click();
  await expect(settingsPage.getByText('Enter a synthetic key.', { exact: true })).toBeVisible();
  await expect(settingsPage.locator('input[type="password"]')).toHaveValue('');
  for (const [device, width, height, theme] of [
    ['desktop-light', 1440, 1000, 'light'], ['desktop-dark', 1440, 1000, 'dark'],
    ['mobile-dark', 390, 844, 'dark'], ['mobile-light', 390, 844, 'light'],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
    const panel = settingsPage.getByRole('tabpanel', { name: 'Model configuration', exact: true });
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect(settingsPage.getByRole('button', { name: 'Cancel sign-in', exact: true })).toBeVisible();
    await panel.evaluate((element) => element.scrollTo(0, 0));
    await page.screenshot({ path: `artifacts/model-settings-a-login-${device}-${info.project.name}.png`, animations: 'disabled' });
    if (width < 768) {
      await settingsPage.getByRole('button', { name: 'Save selection', exact: true }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `artifacts/model-settings-a-login-${device}-bottom-${info.project.name}.png`, animations: 'disabled' });
    }
  }
  await settingsPage.getByRole('button', { name: 'Cancel sign-in', exact: true }).click();
  await expect(settingsPage.getByText('Cancelled.', { exact: true })).toBeVisible();
  await settingsPage.getByRole('button', { name: 'Clear saved credentials', exact: true }).click();
  await expect(settingsPage.getByRole('button', { name: 'Clear saved credentials', exact: true })).toHaveCount(0);
  await expect(settingsPage.getByText('No credentials configured', { exact: true })).toBeVisible();
  await expect(settingsPage.getByRole('status').getByText('The selected provider has no credentials configured. Sign in or configure an API key in Settings.', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/model-settings-a-unconfigured-${info.project.name}.png`, animations: 'disabled' });
  expect(methods).toEqual(['POST cancel', 'POST logout']);
});

test('settings preserves the current unit, autosaved code, conversation input and PTY connection', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  // Other browser tests rename seeded files and stop their shell; use a dedicated file and restart if needed.
  writeFileSync(join(seed.root, 'projects', seed.spaceId, 'settings-navigation.rs'), '// saved settings fixture');
  await page.setViewportSize({ width: 1440, height: 1000 });
  let socketCount = 0, closed = 0;
  page.on('websocket', (socket) => {
    if (socket.url().includes('/api/terminal/socket')) { socketCount++; socket.on('close', () => closed++); }
  });
  const url = `/?space=${seed.spaceId}&tab=unit&unit=${seed.unitIds[0]}`;
  await page.goto(url);
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Project files', exact: true }).click();
  const tree = page.getByRole('tree', { name: 'Project file tree', exact: true });
  await tree.getByRole('treeitem', { name: 'settings-navigation.rs', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit settings-navigation.rs', exact: true });
  const composer = page.getByRole('textbox', { name: 'Ask Agent', exact: true });
  await expect(page.getByRole('textbox', { name: 'Local terminal input', exact: true })).toBeEnabled();
  await expect.poll(() => socketCount).toBe(1);
  await expect(page.getByText('Local · No sandbox', { exact: true })).toBeVisible();
  const restart = page.getByRole('button', { name: 'New terminal', exact: true });
  if (await restart.isVisible()) await restart.click();
  await expect(page.getByRole('button', { name: 'Stop terminal', exact: true })).toBeEnabled();
  await expect(editor).toHaveText('// saved settings fixture', { useInnerText: true });
  await editor.press('ControlOrMeta+a'); await editor.pressSequentially('// unsaved settings navigation');
  await composer.fill('Keep this unit’s unsent question');
  await page.getByRole('button', { name: /Switch to .* theme/ }).click();
  await expect(editor).toHaveText('// unsaved settings navigation', { useInnerText: true });
  await expect(composer).toHaveValue('Keep this unit’s unsent question');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  await expect(editor).toBeHidden();
  const settingsPage = page.getByRole('region', { name: 'Application settings', exact: true });
  await settingsPage.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(settingsPage.getByRole('tabpanel', { name: 'Skills', exact: true }).getByRole('button', { name: 'Import local directory', exact: true })).toBeVisible();
  await settingsPage.getByRole('button', { name: /Switch to .* theme/ }).click();
  await settingsPage.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(editor).toHaveText('// unsaved settings navigation', { useInnerText: true });
  await expect(composer).toHaveValue('Keep this unit’s unsent question');
  await expect.poll(() => readFileSync(join(seed.root, 'projects', seed.spaceId, 'settings-navigation.rs'), 'utf8')).toBe('// unsaved settings navigation');
  await expect(page.getByRole('textbox', { name: 'Local terminal input', exact: true })).toBeEnabled();
  await expect(page).toHaveURL(url);
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await expect(page.getByRole('button', { name: /Switch to .* theme/ })).toHaveCount(1);
  await page.getByRole('button', { name: /Switch to .* theme/ }).click();
  await expect(editor).toHaveText('// unsaved settings navigation', { useInnerText: true });
  await expect(composer).toHaveValue('Keep this unit’s unsent question');
  await expect(page.getByRole('textbox', { name: 'Local terminal input', exact: true })).toBeEnabled();
  expect({ socketCount, closed }).toEqual({ socketCount: 1, closed: 0 });
});

for (const exit of ['category', 'back', 'late-response'] as const) {
  test(`leaving model settings cancels login (${exit})`, async ({ page }) => {
    let release: (() => void) | undefined;
    let started = false, cancelled = false, polls = 0;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    const settings: ModelSettings = {
      selection: { provider: 'synthetic', model: 'fixture-v1', thinkingLevel: 'high' }, ready: false, issue: { code: 'MODEL_CREDENTIALS_MISSING' },
      providers: [{ id: 'synthetic', name: 'Synthetic Provider', models: 1, stored: null, configured: null, auth: { apiKey: { name: 'Fixture key', login: true } } }],
    };
    const login: LoginSession = { id: '00000000-0000-4000-8000-000000000011', providerId: 'synthetic', type: 'api_key', state: 'running', events: [], error: null,
      prompt: { id: '00000000-0000-4000-8000-000000000012', type: 'secret', message: 'Synthetic login in progress' } };
    await page.route('**/api/settings/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/settings/mcp') return route.fulfill({ json: { configuration: { mcpServers: {} }, servers: [] } });
      if (path === '/api/settings/skills') return route.fulfill({ json: { configuration: { paths: [], disabled: [] }, directory: '/synthetic/skills', skills: [], diagnostics: [] } });
      if (path === '/api/settings/model') return route.fulfill({ json: settings });
      if (path.endsWith('/models')) return route.fulfill({ json: [] });
      if (path.endsWith('/login')) { started = true; if (exit === 'late-response') await wait; return route.fulfill({ json: login }); }
      if (path.endsWith('/cancel')) { expect(route.request().method()).toBe('POST'); cancelled = true; return route.fulfill({ json: login }); }
      polls++; return route.fulfill({ json: login });
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Application settings', exact: true }).click();
    const settingsPage = page.getByRole('region', { name: 'Application settings', exact: true });
    await settingsPage.getByRole('button', { name: 'Enter API Key', exact: true }).click();
    await expect.poll(() => started).toBe(true);
    if (exit !== 'late-response') await expect(settingsPage.getByText('Synthetic login in progress')).toBeVisible();
    if (exit === 'category') await settingsPage.getByRole('tab', { name: 'MCP', exact: true }).click();
    else await settingsPage.getByRole('button', { name: 'Back', exact: true }).click();
    release!();
    await expect.poll(() => cancelled).toBe(true);
    const count = polls;
    await page.waitForTimeout(1000); // Span one scheduled poll to check cleanup, not just the cancel request.
    expect(polls).toBe(count);
  });
}

test('real MCP and Skills settings persist, connect, toggle and fit desktop/mobile', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const automatic = join(seed.root, 'skills', 'reviewing-loops');
  const external = join(seed.root, 'external-skills');
  const manual = join(external, 'explaining-types');
  mkdirSync(automatic, { recursive: true }); mkdirSync(manual, { recursive: true });
  writeFileSync(join(automatic, 'SKILL.md'), '---\nname: reviewing-loops\ndescription: Explain loop conditions when studying iteration.\n---\nReview the counter and exit condition.');
  writeFileSync(join(manual, 'SKILL.md'), '---\nname: explaining-types\ndescription: Explain type errors and suggest a small example.\ndisable-model-invocation: true\n---\nUse one concrete example.');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: /JSON/ })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Add MCP Server', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Server name', { exact: true }).fill('arithmetic');
  await dialog.getByLabel('Launch command', { exact: true }).fill(process.execPath);
  await dialog.getByLabel('Launch arguments', { exact: true }).fill(resolve('tests/fixtures/mcp-server.mjs'));
  await dialog.getByRole('button', { name: /Advanced configuration/ }).click();
  await dialog.getByRole('button', { name: 'Add environment variable', exact: true }).click();
  await dialog.getByLabel('Name of environment variable 1', { exact: true }).fill('RMHTC_FIXTURE_TOKEN');
  await dialog.getByLabel('Value of environment variable 1', { exact: true }).fill('synthetic-browser-key');
  await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByText('Connected', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Add MCP Server', exact: true }).click();
  await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
  const config = dialog.getByLabel('Server configuration JSON', { exact: true });
  await config.fill(JSON.stringify({ mcpServers: { unavailable: { command: '/nonexistent-rmhtc-fixture-command', timeout: 1 } } }));
  await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByText('Connection failed', { exact: true })).toBeVisible();
  await expect(settings.getByRole('switch', { name: 'Enable unavailable', exact: true })).toBeChecked();
  await expect(settings.getByRole('listitem', { name: 'unavailable', exact: true }).getByText(/ tools/)).toHaveCount(0);
  await expect(settings.getByText('subtract', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/mcp-server-list-${info.project.name}.png`, animations: 'disabled' });
  await settings.getByText('4 tools', { exact: true }).click();
  await expect(settings.getByText('subtract', { exact: true })).toBeVisible();
  await expect(settings.getByText('Subtract right from left.', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/extensions-mcp-desktop-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/extensions-mcp-mobile-${info.project.name}.png`, animations: 'disabled' });
  await settings.getByRole('switch', { name: 'Enable arithmetic', exact: true }).click();
  await expect(settings.getByText('Disabled', { exact: true })).toBeVisible();
  await expect(settings.getByRole('switch', { name: 'Enable arithmetic', exact: true })).not.toBeChecked();
  await settings.getByRole('switch', { name: 'Enable arithmetic', exact: true }).click();
  await expect(settings.getByText('Connected', { exact: true })).toBeVisible();
  await settings.getByRole('button', { name: 'Configure arithmetic', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
  await expect(config).not.toHaveValue(/synthetic-browser-key/);
  const persisted = await config.inputValue();
  await dialog.getByLabel('Server name', { exact: true }).fill('arithmetic-renamed');
  await config.fill('{broken');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog.getByText('The configuration is not valid JSON. Please check it before saving.', { exact: true })).toBeVisible();
  await expect(config).toHaveValue('{broken');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/extensions-mcp-mobile-config-${info.project.name}.png`, animations: 'disabled' });
  await config.fill(persisted);
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'arithmetic-renamed', exact: true })).toBeVisible();
  const stored = JSON.parse(readFileSync(join(seed.root, 'mcp.json'), 'utf8'));
  expect(stored.mcpServers['arithmetic-renamed'].env.RMHTC_FIXTURE_TOKEN).toBe('synthetic-browser-key');
  expect(stored.mcpServers.arithmetic).toBeUndefined();
  await settings.getByRole('button', { name: 'Configure arithmetic-renamed', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Reconnect', exact: true }).click();
  await expect(settings.getByText('Connected', { exact: true })).toBeVisible();
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(settings.getByRole('textbox', { name: /path/i })).toHaveCount(0);
  await settings.getByRole('button', { name: 'Import local directory', exact: true }).click();
  const paths = dialog.getByLabel('Directory or SKILL.md path', { exact: true });
  await paths.fill(external);
  await dialog.getByRole('button', { name: 'Add directory', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'reviewing-loops', exact: true })).toBeVisible();
  await expect(settings.getByText('Manual invocation only', { exact: true })).toBeVisible();
  expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/extensions-skills-mobile-${info.project.name}.png`, animations: 'disabled' });
  await settings.getByRole('button', { name: 'Manage explaining-types', exact: true }).click();
  await page.getByRole('menuitem', { name: 'View details', exact: true }).click();
  await expect(dialog.getByLabel('Skill file content', { exact: true })).toContainText('Use one concrete example.');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/extensions-skills-mobile-details-${info.project.name}.png`, animations: 'disabled' });
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await settings.getByRole('heading', { name: 'Skills', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/extensions-skills-desktop-${info.project.name}.png`, animations: 'disabled' });
  await settings.getByRole('switch', { name: 'Enable reviewing-loops', exact: true }).click();
  await expect(settings.getByRole('switch', { name: 'Enable reviewing-loops', exact: true })).not.toBeChecked();
  await settings.getByRole('button', { name: 'Rescan', exact: true }).click();
  // Settings own a URL, so a reload stays on the settings page.
  await page.reload();
  await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
  await expect(settings.getByRole('heading', { name: 'explaining-types', exact: true })).toBeVisible();
  await expect(settings.getByRole('switch', { name: 'Enable reviewing-loops', exact: true })).not.toBeChecked();
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  await expect(settings.getByText('Connected', { exact: true }).first()).toBeVisible();
  await settings.getByRole('button', { name: 'Configure arithmetic-renamed', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
  await expect(config).not.toHaveValue(/synthetic-browser-key/);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Stop every fixture server through the same settings API before browser teardown.
  for (const name of ['arithmetic-renamed', 'unavailable']) {
    await settings.getByRole('button', { name: `Configure ${name}`, exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await dialog.getByRole('button', { name: 'Delete server', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  }
  await expect(settings.getByText('No MCP servers configured yet.', { exact: true })).toBeVisible();
});

for (const system of ['light', 'dark'] as const) {
  test(`theme follows ${system} system until an explicit choice, preserves edits and survives reload`, async ({ page }, info) => {
    const selected = system === 'light' ? 'dark' : 'light';
    const initialLabel = system === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
    const selectedLabel = system === 'light' ? 'Switch to light theme' : 'Switch to dark theme';
    await page.emulateMedia({ colorScheme: system });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    const home = page.getByRole('textbox', { name: 'What would you like to learn?', exact: true });
    await home.fill('Keep the unsent learning requirement when switching theme');
    const spacesButton = page.getByRole('button', { name: 'Learning spaces', exact: true });
    const desktopSpaces = (await spacesButton.boundingBox())!;
    expect((await page.getByRole('button', { name: initialLabel, exact: true }).boundingBox())!.x)
      .toBeGreaterThanOrEqual(desktopSpaces.x + desktopSpaces.width);
    await page.getByRole('button', { name: 'Application settings', exact: true }).click();
    const settings = page.getByRole('region', { name: 'Application settings', exact: true });
    await expect(settings.getByRole('button', { name: initialLabel, exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${system}\\b`));
    // Before a manual choice the app still follows live system changes.
    await page.emulateMedia({ colorScheme: selected });
    await expect(settings.getByRole('button', { name: selectedLabel, exact: true })).toBeVisible();
    await page.emulateMedia({ colorScheme: system });
    await expect(settings.getByRole('button', { name: initialLabel, exact: true })).toBeVisible();
    await settings.getByRole('tab', { name: 'Skills', exact: true }).click();
    const config = settings.getByRole('textbox', { name: 'Filter installed skills', exact: true });
    await config.fill('Uncommitted theme-switch input');
    const unsaved = await config.inputValue();
    const toggle = settings.getByRole('button', { name: initialLabel, exact: true });
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(settings.getByRole('button', { name: selectedLabel, exact: true })).toBeFocused();
    await expect(config).toHaveValue(unsaved);
    await expect(settings.getByRole('button', { name: 'Import local directory', exact: true })).toBeEnabled();
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${selected}\\b`));
    expect(await page.evaluate(() => getComputedStyle(document.body).colorScheme)).toBe(selected);
    expect(await page.evaluate(() => localStorage.getItem('rmhtc-theme'))).toBe(selected);
    expect(await page.locator('meta[name="theme-color"]').evaluateAll((metas) => metas.map((meta) => meta.getAttribute('content'))))
      .toEqual(selected === 'dark' ? ['#0a0a0a', '#0a0a0a'] : ['#ffffff', '#ffffff']);
    await page.screenshot({ path: `artifacts/theme-skills-${selected}-${info.project.name}.png`, animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await settings.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/theme-skills-${selected}-mobile-${info.project.name}.png`, animations: 'disabled' });
    await settings.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(home).toHaveValue('Keep the unsent learning requirement when switching theme');
    await expect(page.locator('header')).toHaveCount(1);
    expect(await page.locator('header').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    // The product name is long; at the narrowest tested width it must still sit on one line.
    expect((await page.locator('header').getByText('Remind Me How To Code', { exact: true }).boundingBox())!.height).toBeLessThan(30);
    for (const name of [selectedLabel, 'Application settings', 'Learning spaces']) {
      const bounds = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);
    }
    const mobileSpaces = (await spacesButton.boundingBox())!;
    expect((await page.getByRole('button', { name: selectedLabel, exact: true }).boundingBox())!.x)
      .toBeGreaterThanOrEqual(mobileSpaces.x + mobileSpaces.width);
    await page.screenshot({ path: `artifacts/global-theme-home-${selected}-mobile-${info.project.name}.png`, animations: 'disabled' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: `artifacts/theme-home-${selected}-${info.project.name}.png`, animations: 'disabled' });
    // Opposing system preferences must not override the saved manual choice.
    await page.emulateMedia({ colorScheme: selected });
    await page.emulateMedia({ colorScheme: system });
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${selected}\\b`));
    await page.reload();
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${selected}\\b`));
    expect(await page.evaluate(() => getComputedStyle(document.body).colorScheme)).toBe(selected);
    const data = seed(info);
    await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`);
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${selected}\\b`));
    await expect(page.getByRole('heading', { name: 'Ownership and borrowing', exact: true })).toBeVisible();
    await page.screenshot({ path: `artifacts/theme-unit-${selected}-${info.project.name}.png`, animations: 'disabled' });
  });
}

test('theme preferences synchronize across tabs and clearing storage restores system theme', async ({ page, context }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const other = await context.newPage();
  try {
    await other.emulateMedia({ colorScheme: 'light' });
    await other.goto('/diagnostics');
    await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
    await expect(other.locator('html')).toHaveClass(/\bdark\b/);
    await other.evaluate(() => localStorage.removeItem('rmhtc-theme'));
    await expect(page.getByRole('button', { name: 'Switch to dark theme', exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveClass(/\blight\b/);
  } finally { await other.close(); }
});

test('a theme saved under the old tmc-theme key is moved to rmhtc-theme once', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  // Seed only the first load, so the reload proves the move is permanent.
  await page.addInitScript(() => {
    if (sessionStorage.getItem('seeded')) return;
    sessionStorage.setItem('seeded', '1');
    localStorage.setItem('tmc-theme', 'dark');
  });
  await page.goto('/');
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  expect(await page.evaluate(() => [localStorage.getItem('rmhtc-theme'), localStorage.getItem('tmc-theme')])).toEqual(['dark', null]);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  expect(await page.evaluate(() => [localStorage.getItem('rmhtc-theme'), localStorage.getItem('tmc-theme')])).toEqual(['dark', null]);
});

test('theme switching still works when browser storage is unavailable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage unavailable', 'SecurityError'); } });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
  await expect(page.locator('html')).toHaveClass(/\blight\b/);
  expect(await page.evaluate(() => getComputedStyle(document.body).colorScheme)).toBe('light');
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  expect(errors).toEqual([]);
});

test('global theme controls work throughout learning without opening settings', async ({ page }, info) => {
  const data = seed(info);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const toggle = async (scene: string) => {
    const button = page.getByRole('button', { name: /Switch to .* theme/ });
    await expect(button).toHaveCount(1);
    await expect(button).toBeVisible();
    await expect(page.getByRole('region', { name: 'Application settings', exact: true })).toHaveCount(0);
    const next = (await button.getAttribute('aria-label')) === 'Switch to dark theme' ? 'dark' : 'light';
    await button.click();
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${next}\\b`));
    await page.screenshot({ path: `artifacts/global-theme-${scene}-${info.project.name}.png`, animations: 'disabled' });
  };
  await page.goto('/');
  await page.getByLabel('What would you like to learn?', { exact: true }).fill('Global buttons keep the learning requirement draft');
  await toggle('home');
  await expect(page.getByLabel('What would you like to learn?', { exact: true })).toHaveValue('Global buttons keep the learning requirement draft');
  await page.getByRole('button', { name: 'Learning spaces', exact: true }).click();
  await toggle('spaces');
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  await expect(page.getByRole('heading', { name: 'Storage check Rust', exact: true })).toBeVisible();
  await toggle('route');
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`);
  await expect(page.getByRole('heading', { name: 'Ownership and borrowing', exact: true })).toBeVisible();
  await toggle('unit');
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await toggle('fullscreen');
  await page.getByRole('button', { name: 'Exit fullscreen', exact: true }).click();
  await page.goto(`/?space=${data.spaceId}&tab=result&unit=${data.unitIds[0]}&record=${data.recordId}`);
  await expect(page.getByText('Acceptance record: more evidence needed', { exact: true })).toBeVisible();
  await toggle('result');
  await page.goto('/diagnostics');
  await toggle('diagnostics');
});

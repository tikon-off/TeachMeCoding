import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { SearchProvider, SearchSettings } from '../../packages/contracts/src/settings';
import type { seedWorkspaces } from '../seed-workspaces';

function searchFixture(provider: SearchProvider = 'brave'): SearchSettings {
  return { enabled: true, provider, providers: [
    { id: 'brave', name: 'Brave Search', authentication: 'api_key', apiKeyUrl: 'https://api-dashboard.search.brave.com/app/keys', configured: 'saved', ready: true },
    { id: 'tavily', name: 'Tavily', authentication: 'api_key', apiKeyUrl: 'https://app.tavily.com/home', configured: null, ready: false },
    { id: 'exa', name: 'Exa', authentication: 'api_key', apiKeyUrl: 'https://dashboard.exa.ai/api-keys', configured: null, ready: false },
    { id: 'firecrawl', name: 'Firecrawl', authentication: 'api_key', configured: null, ready: false },
    { id: 'parallel', name: 'Parallel', authentication: 'api_key', configured: null, ready: false },
    { id: 'perplexity', name: 'Perplexity Search', authentication: 'api_key', configured: null, ready: false },
    { id: 'minimax', name: 'MiniMax Search', authentication: 'api_key', configured: null, ready: false, region: 'global' },
    { id: 'gemini', name: 'Gemini', authentication: 'api_key', configured: 'saved', ready: true, model: 'gemini-3.6-flash' },
    { id: 'grok', name: 'Grok', authentication: 'api_key', configured: null, ready: false, model: 'grok-4.7' },
    { id: 'kimi', name: 'Kimi', authentication: 'api_key', configured: 'saved', ready: true, model: 'kimi-k2.6', region: 'global' },
    { id: 'duckduckgo', name: 'DuckDuckGo', authentication: 'none', configured: null, ready: true },
    { id: 'firecrawl-free', name: 'Firecrawl Free', authentication: 'none', configured: null, ready: true },
    { id: 'ollama', name: 'Ollama Web Search', authentication: 'api_key', apiKeyUrl: 'https://ollama.com/settings/keys', configured: null, ready: false },
  ] };
}

type SearchWrite = { enabled?: boolean; provider?: SearchProvider; apiKey?: string | null; model?: string; region?: 'global' | 'cn' };
async function mockSearch(page: Page, initial = searchFixture()) {
  const fixture = { settings: initial, writes: [] as SearchWrite[], failWrite: false, searches: 0 };
  await page.route('**/api/settings/search', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: fixture.settings });
    const input = route.request().postDataJSON() as SearchWrite;
    fixture.writes.push(input);
    if (fixture.failWrite) return route.fulfill({ status: 503, json: { code: 'SETTINGS_READ_FAILED' } });
    fixture.settings = { ...fixture.settings,
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      ...(input.provider ? { provider: input.provider } : {}),
      providers: fixture.settings.providers.map((entry) => entry.id === (input.provider ?? fixture.settings.provider) ? {
        ...entry, ...(input.apiKey ? { configured: 'saved' as const, ready: true } : {}),
        ...(input.apiKey === null ? { configured: null, ready: entry.authentication === 'none' } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}), ...(input.region !== undefined ? { region: input.region } : {}),
      } : entry),
    };
    return route.fulfill({ json: fixture.settings });
  });
  // Every diagnostic request is intercepted: no paid search/model calls.
  await page.route('**/api/settings/search/test', (route) => {
    fixture.searches++;
    expect(route.request().postDataJSON()).toEqual({ query: 'Rust official documentation', count: 5 });
    return route.fulfill({ json: { provider: fixture.settings.provider, query: 'Rust official documentation', tookMs: 19, untrusted: true, results: [] } });
  });
  return fixture;
}

async function openSearch(page: Page) {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Application settings', exact: true });
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  const panel = region.getByRole('tabpanel', { name: 'Search services', exact: true });
  await expect(panel.getByLabel('Search provider', { exact: true })).toBeVisible();
  return { region, panel };
}

async function chooseProvider(page: Page, name: string) {
  const panel = page.getByRole('tabpanel', { name: 'Search services', exact: true });
  await panel.getByLabel('Search provider', { exact: true }).click();
  await page.getByRole('option', { name, exact: true }).click();
}

test('search settings persist per-provider secrets and enable state without changing the model, and fit both themes/mobile', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const errors: string[] = [], responses: Promise<string>[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    if (new URL(response.url()).pathname === '/api/settings/search') responses.push(response.text());
  });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const model = await page.evaluate(async () => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await (await fetch('/api/settings/model', { headers: { 'X-RMHTC-Token': token } })).json()).selection;
  });
  const draft = page.getByRole('textbox', { name: 'What would you like to learn?', exact: true });
  await draft.fill('Keep learning input outside search settings');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Application settings', exact: true });
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  const panel = region.getByRole('tabpanel', { name: 'Search services', exact: true });
  const toggle = panel.getByRole('switch', { name: 'Enable search services', exact: true });
  const key = panel.getByLabel('API Key', { exact: true });
  const provider = panel.getByLabel('Search provider', { exact: true });
  const providerValue = provider.locator('[data-slot="select-value"]');
  const save = panel.getByRole('button', { name: 'Save configuration', exact: true });
  await expect(toggle).not.toBeChecked();
  await expect(providerValue).toHaveText('Brave Search');
  await expect(panel.getByText(/Change provider|Credentials are stored only on the server|Test uses the saved configuration|Search queries are sent to the selected provider/)).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeDisabled();
  await page.screenshot({ path: `artifacts/search-settings-off-${info.project.name}.png`, animations: 'disabled' });

  await key.fill('synthetic-brave-browser-secret');
  await expect(key).toHaveAttribute('type', 'password');
  await save.click();
  await expect(panel.getByText('Credentials saved', { exact: true })).toBeVisible();
  await expect(key).toHaveValue(''); await expect(save).toBeDisabled();
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeEnabled();
  await toggle.focus(); await page.keyboard.press('Space'); await expect(toggle).toBeChecked();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `artifacts/search-settings-on-${info.project.name}.png`, animations: 'disabled' });
  await provider.click();
  await expect(page.getByRole('option', { name: 'Exa', exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/search-settings-provider-menu-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('option', { name: 'Tavily', exact: true }).click();
  await expect(key).toHaveValue('');
  await expect(panel.getByText('No credentials configured', { exact: true })).toBeVisible();
  await key.fill('synthetic-tavily-browser-secret');
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeDisabled();
  // The master switch saves only enable state and must not commit or discard the provider/key draft.
  await toggle.focus(); await page.keyboard.press('Space'); await expect(toggle).not.toBeChecked();
  await expect(providerValue).toHaveText('Tavily'); await expect(key).toHaveValue('synthetic-tavily-browser-secret');
  expect(JSON.parse(readFileSync(join(seed.root, 'search.json'), 'utf8')).provider).toBe('brave');
  await region.getByRole('tab', { name: 'MCP', exact: true }).click();
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  await expect(key).toHaveValue('synthetic-tavily-browser-secret');
  await save.click(); await expect(key).toHaveValue('');
  await toggle.focus(); await page.keyboard.press('Space'); await expect(toggle).toBeChecked();

  for (const [name, width, height, dark] of [
    ['desktop-light', 1440, 1000, false], ['desktop-dark', 1440, 1000, true],
    ['mobile-dark', 390, 844, true], ['mobile-light', 390, 844, false], ['narrow-light', 320, 780, false],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(region.getByRole('tablist')).toHaveAttribute('data-orientation', width >= 768 ? 'vertical' : 'horizontal');
    const change = region.getByRole('button', { name: dark ? 'Switch to dark theme' : 'Switch to light theme', exact: true });
    if (await change.isVisible()) await change.click();
    await expect(page.locator('html')).toHaveClass(dark ? /dark/ : /light/);
    await expect.poll(() => region.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    // Vertical tabs include an invisible ::after underline beyond the list; horizontal phone tabs must fit.
    if (width < 768) await expect.poll(() => region.getByRole('tablist').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await expect.poll(() => panel.locator('[data-slot="card-footer"]').evaluate((element) => {
      const card = element.closest('[data-slot="card"]')!;
      return getComputedStyle(element).backgroundColor === getComputedStyle(card).backgroundColor;
    })).toBe(true);
    await panel.evaluate((element) => element.scrollTo(0, 0));
    await page.screenshot({ path: `artifacts/search-settings-${name}-${info.project.name}.png`, animations: 'disabled' });
  }
  const stored = JSON.parse(readFileSync(join(seed.root, 'search.json'), 'utf8'));
  expect(stored).toEqual({ enabled: true, provider: 'tavily', apiKeys: { brave: 'synthetic-brave-browser-secret', tavily: 'synthetic-tavily-browser-secret' } });
  await region.getByRole('button', { name: 'Back', exact: true }).click(); await expect(draft).toHaveValue('Keep learning input outside search settings');
  await page.reload(); await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  await expect(toggle).toBeChecked(); await expect(providerValue).toHaveText('Tavily'); await expect(key).toHaveValue('');
  await provider.click(); await page.getByRole('option', { name: 'Brave Search', exact: true }).click();
  await save.click(); await expect(panel.getByText('Credentials saved', { exact: true })).toBeVisible();
  expect(JSON.parse(readFileSync(join(seed.root, 'search.json'), 'utf8')).apiKeys.brave).toBe('synthetic-brave-browser-secret');
  // Remove key deletes only the selected provider's stored key on the real server; the other provider keeps its key.
  await panel.getByRole('button', { name: 'Remove key', exact: true }).click();
  await expect(panel.getByText('No credentials configured', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Remove key', exact: true })).toHaveCount(0);
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeDisabled();
  expect(JSON.parse(readFileSync(join(seed.root, 'search.json'), 'utf8')).apiKeys).toEqual({ tavily: 'synthetic-tavily-browser-secret' });
  expect(await page.evaluate(async () => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await (await fetch('/api/settings/model', { headers: { 'X-RMHTC-Token': token } })).json()).selection;
  })).toEqual(model);
  const bodies = await Promise.all(responses);
  expect(bodies.length).toBeGreaterThan(0); expect(bodies.every((body) => !body.includes('synthetic-'))).toBe(true);
  expect(errors).toEqual([]);
});

test('Remove key appears only for a saved key, deletes just that provider\'s key and keeps drafts and other providers', async ({ page }, info) => {
  const fixture = await mockSearch(page);
  const { panel } = await openSearch(page);
  const remove = panel.getByRole('button', { name: 'Remove key', exact: true });
  const key = panel.getByLabel('API Key', { exact: true });
  await expect(panel.getByText('Credentials saved', { exact: true })).toBeVisible(); await expect(remove).toBeEnabled();
  await page.screenshot({ path: `artifacts/search-13-remove-key-${info.project.name}.png`, animations: 'disabled' });
  // Typing a new key makes the form dirty: removal waits until it is saved or cleared.
  await key.fill('synthetic-replacement-key'); await expect(remove).toBeDisabled(); await key.fill(''); await expect(remove).toBeEnabled();
  // A failed write keeps the key and shows the error.
  fixture.failWrite = true; await remove.click();
  await expect(panel.getByRole('alert').first()).toBeVisible(); await expect(panel.getByText('Credentials saved', { exact: true })).toBeVisible();
  fixture.failWrite = false; await remove.click();
  await expect(panel.getByText('No credentials configured', { exact: true })).toBeVisible(); await expect(remove).toHaveCount(0);
  expect(fixture.writes).toEqual([{ provider: 'brave', apiKey: null }, { provider: 'brave', apiKey: null }]);
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeDisabled();
  await expect(panel.getByText('Search is enabled, but the current service has no credentials. Please save an API Key first.', { exact: true })).toBeVisible();
  // Another provider keeps its own saved key; its action waits until that provider is the saved one. Without a key there is no action.
  await chooseProvider(page, 'Gemini'); await expect(panel.getByText('Credentials saved', { exact: true })).toBeVisible(); await expect(remove).toBeDisabled();
  await chooseProvider(page, 'Tavily'); await expect(remove).toHaveCount(0);
  await chooseProvider(page, 'DuckDuckGo'); await expect(remove).toHaveCount(0);
});

test('failed search writes keep drafts and toggle state; diagnostics show safe errors, results and genuine empty responses', async ({ page }, info) => {
  let settings: SearchSettings = { enabled: true, provider: 'brave', providers: [
    { id: 'brave', name: 'Brave Search', authentication: 'api_key', apiKeyUrl: 'https://api-dashboard.search.brave.com/app/keys', configured: 'saved', ready: true },
    { id: 'tavily', name: 'Tavily', authentication: 'api_key', apiKeyUrl: 'https://app.tavily.com/home', configured: null, ready: false },
    { id: 'exa', name: 'Exa', authentication: 'api_key', apiKeyUrl: 'https://dashboard.exa.ai/api-keys', configured: null, ready: false },
  ] };
  let failWrite = true, failTest = true, empty = false, searches = 0;
  await page.route('**/api/settings/search', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: settings });
    if (failWrite) return route.fulfill({ status: 503, json: { code: 'SETTINGS_READ_FAILED' } });
    const input = route.request().postDataJSON();
    settings = { ...settings, ...(input.enabled !== undefined ? { enabled: input.enabled } : {}), ...(input.provider ? { provider: input.provider } : {}),
      providers: settings.providers.map((entry) => input.apiKey && entry.id === (input.provider ?? settings.provider) ? { ...entry, configured: 'saved', ready: true } : entry) };
    return route.fulfill({ json: settings });
  });
  // Diagnostic fixtures never call a paid search API or a model.
  await page.route('**/api/settings/search/test', async (route) => {
    searches++; expect(route.request().postDataJSON()).toEqual({ query: 'Rust official documentation', count: 5 });
    if (failTest) return route.fulfill({ status: 503, json: { code: 'SEARCH_AUTH_FAILED', params: { provider: 'Tavily' } } });
    return route.fulfill({ json: { provider: 'tavily', query: 'Rust official documentation', tookMs: 37, untrusted: true, results: empty ? [] : [
      { title: 'Synthetic search result: official Rust documentation', url: 'https://doc.rust-lang.org/book/', snippet: '<script>window.searchSnippetExecuted=true</script> The untrusted external snippet is displayed as text only.' },
    ] } });
  });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Application settings', exact: true });
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  const panel = region.getByRole('tabpanel', { name: 'Search services', exact: true });
  const key = panel.getByLabel('API Key', { exact: true });
  const toggle = panel.getByRole('switch', { name: 'Enable search services', exact: true });
  await toggle.focus(); await page.keyboard.press('Space');
  await expect(panel.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible(); await expect(toggle).toBeChecked();
  await panel.getByLabel('Search provider', { exact: true }).click(); await page.getByRole('option', { name: 'Tavily', exact: true }).click();
  await key.fill('synthetic-unsaved-key'); await panel.getByRole('button', { name: 'Save configuration', exact: true }).click();
  await expect(panel.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible(); await expect(key).toHaveValue('synthetic-unsaved-key');
  await expect(panel.getByRole('button', { name: 'Test search', exact: true })).toBeDisabled(); expect(searches).toBe(0);
  await page.screenshot({ path: `artifacts/search-settings-save-error-${info.project.name}.png`, animations: 'disabled' });
  failWrite = false; await panel.getByRole('button', { name: 'Save configuration', exact: true }).click(); await expect(key).toHaveValue('');
  const diagnose = panel.getByRole('button', { name: 'Test search', exact: true });
  await diagnose.click(); await expect(panel.getByText('Tavily: authentication failed. Check your API key.', { exact: true })).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/search-settings-test-error-${info.project.name}.png`, animations: 'disabled' });
  failTest = false; await diagnose.click();
  await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toBeVisible();
  await expect(panel.getByText('Tavily · 1 result · 37 ms', { exact: true })).toBeVisible();
  await expect(panel.getByRole('link', { name: 'Synthetic search result: official Rust documentation', exact: true })).toHaveAttribute('href', 'https://doc.rust-lang.org/book/');
  expect(await page.evaluate(() => 'searchSnippetExecuted' in window)).toBe(false);
  await page.screenshot({ path: `artifacts/search-settings-test-results-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(region.getByRole('tablist')).toHaveAttribute('data-orientation', 'horizontal');
  await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await panel.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await page.screenshot({ path: `artifacts/search-settings-test-results-mobile-${info.project.name}.png`, animations: 'disabled' });
  empty = true; await diagnose.click(); await expect(panel.getByText('The service responded, but no matching results were found.', { exact: true })).toBeVisible();
  await expect(panel.getByText('Tavily · 0 results · 37 ms', { exact: true })).toBeVisible(); expect(searches).toBe(3);
});

test('13-provider metadata controls fields, no-key readiness and concise warnings on desktop/mobile', async ({ page }, info) => {
  const fixture = await mockSearch(page);
  const { panel } = await openSearch(page);
  const provider = panel.getByLabel('Search provider', { exact: true });
  await provider.click();
  await expect(page.getByRole('option')).toHaveCount(13);
  expect(await page.getByRole('option').allTextContents()).toEqual(fixture.settings.providers.map((entry) => entry.name));
  await page.screenshot({ path: `artifacts/search-13-dropdown-desktop-${info.project.name}.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await provider.click();
  await page.screenshot({ path: `artifacts/search-13-dropdown-mobile-${info.project.name}.png`, animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 1000 });
  for (const entry of fixture.settings.providers) {
    await chooseProvider(page, entry.name);
    await expect(panel.getByLabel('API Key', { exact: true })).toHaveCount(entry.authentication === 'api_key' ? 1 : 0);
    await expect(panel.getByLabel('Search model', { exact: true })).toHaveCount(entry.model !== undefined ? 1 : 0);
    await expect(panel.getByLabel('Service region', { exact: true })).toHaveCount(entry.region !== undefined ? 1 : 0);
    if (entry.model !== undefined) await expect(panel.getByLabel('Search model', { exact: true })).toHaveValue(entry.model);
    if (entry.authentication === 'none') await expect(panel.getByText('No API Key required', { exact: true })).toBeVisible();
    if (entry.authentication === 'api_key') {
      await expect(panel.getByText(entry.configured === 'saved' ? 'Credentials saved' : 'No credentials configured', { exact: true })).toBeVisible();
      await expect(panel.getByLabel('API Key', { exact: true })).toHaveAttribute('type', 'password');
      await expect(panel.getByLabel('API Key', { exact: true })).toHaveValue('');
    }
    if (entry.id === 'ollama') {
      await expect(panel.getByText('No credentials configured', { exact: true })).toBeVisible();
      await expect(panel.getByRole('link', { name: 'Get API Key', exact: true })).toHaveAttribute('href', 'https://ollama.com/settings/keys');
    }
  }
  const save = panel.getByRole('button', { name: 'Save configuration', exact: true });
  const diagnose = panel.getByRole('button', { name: 'Test search', exact: true });
  for (const name of ['DuckDuckGo', 'Firecrawl Free']) {
    await chooseProvider(page, name); await save.click();
    await expect(save).toBeDisabled(); await expect(diagnose).toBeEnabled();
    await expect(panel.getByRole('alert')).toHaveCount(0);
    expect(fixture.writes.at(-1)).toEqual({ provider: name === 'DuckDuckGo' ? 'duckduckgo' : 'firecrawl-free' });
    await diagnose.click(); await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toBeVisible();
  }
  for (const [device, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await panel.evaluate((element) => element.scrollTo(0, 0));
    await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/search-13-no-key-${device}-${info.project.name}.png`, animations: 'disabled' });
  }
  await chooseProvider(page, 'Ollama Web Search'); await save.click();
  await expect(panel.getByText('Search is enabled, but the current service has no credentials. Please save an API Key first.', { exact: true })).toBeVisible();
  await expect(diagnose).toBeDisabled();
  expect(fixture.searches).toBe(2);
});

test('search model and region drafts survive tabs, toggle and failed saves, then restore per-provider saved options', async ({ page }, info) => {
  const fixture = await mockSearch(page, searchFixture('brave'));
  const { region, panel } = await openSearch(page);
  const model = panel.getByLabel('Search model', { exact: true });
  const serviceRegion = panel.getByLabel('Service region', { exact: true });
  const regionValue = serviceRegion.locator('[data-slot="select-value"]');
  const key = panel.getByLabel('API Key', { exact: true });
  const toggle = panel.getByRole('switch', { name: 'Enable search services', exact: true });
  const save = panel.getByRole('button', { name: 'Save configuration', exact: true });
  const diagnose = panel.getByRole('button', { name: 'Test search', exact: true });
  await chooseProvider(page, 'Kimi');
  await model.fill('kimi-browser-draft'); await key.fill('synthetic-kimi-draft');
  await serviceRegion.click(); await page.getByRole('option', { name: 'China', exact: true }).click();
  await toggle.click(); await expect(toggle).not.toBeChecked();
  expect(fixture.writes.at(-1)).toEqual({ enabled: false }); expect(fixture.settings.provider).toBe('brave');
  await expect(model).toHaveValue('kimi-browser-draft'); await expect(key).toHaveValue('synthetic-kimi-draft');
  await expect(regionValue).toHaveText('China');
  await region.getByRole('tab', { name: 'MCP', exact: true }).click();
  await region.getByRole('tab', { name: 'Search services', exact: true }).click();
  await expect(model).toHaveValue('kimi-browser-draft'); await expect(key).toHaveValue('synthetic-kimi-draft');
  await expect(regionValue).toHaveText('China'); await expect(diagnose).toBeDisabled();
  fixture.failWrite = true;
  await toggle.click(); await expect(panel.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible();
  await expect(toggle).not.toBeChecked(); await expect(model).toHaveValue('kimi-browser-draft');
  await save.click(); await expect(panel.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible();
  await expect(model).toHaveValue('kimi-browser-draft'); await expect(key).toHaveValue('synthetic-kimi-draft');
  await expect(regionValue).toHaveText('China'); expect(fixture.settings.provider).toBe('brave');
  fixture.failWrite = false; await save.click(); await expect(save).toBeDisabled(); await expect(key).toHaveValue('');
  expect(fixture.writes.at(-1)).toEqual({ provider: 'kimi', apiKey: 'synthetic-kimi-draft', model: 'kimi-browser-draft', region: 'cn' });
  await toggle.click(); await expect(toggle).toBeChecked(); await diagnose.click();
  await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toBeVisible();
  await model.fill('kimi-next-draft');
  await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toHaveCount(0); await expect(diagnose).toBeDisabled();
  await model.fill('kimi-browser-draft'); await expect(save).toBeDisabled(); await diagnose.click();
  await serviceRegion.click(); await page.getByRole('option', { name: 'Global', exact: true }).click();
  await expect(panel.getByRole('heading', { name: 'Test complete', exact: true })).toHaveCount(0); await expect(diagnose).toBeDisabled();
  await key.fill('synthetic-discarded-on-provider-switch');
  await chooseProvider(page, 'Gemini'); await expect(model).toHaveValue('gemini-3.6-flash'); await expect(serviceRegion).toHaveCount(0);
  await expect(key).toHaveValue('');
  await model.fill('gemini-unsaved'); await chooseProvider(page, 'Grok'); await expect(model).toHaveValue('grok-4.7');
  await chooseProvider(page, 'Gemini'); await expect(model).toHaveValue('gemini-3.6-flash');
  await chooseProvider(page, 'MiniMax Search'); await expect(model).toHaveCount(0); await expect(regionValue).toHaveText('Global');
  await chooseProvider(page, 'Kimi'); await expect(model).toHaveValue('kimi-browser-draft'); await expect(regionValue).toHaveText('China');
  await expect(key).toHaveValue(''); await expect(save).toBeDisabled();
  for (const [device, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height }); await panel.evaluate((element) => element.scrollTo(0, 0));
    await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/search-13-model-region-${device}-${info.project.name}.png`, animations: 'disabled' });
  }
});

test('answers and sources from an answer-style provider are rendered as safe text', async ({ page }, info) => {
  await mockSearch(page, searchFixture('gemini'));
  const errors: string[] = [], remoteImages: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => { if (request.url().startsWith('https://evil.example/')) remoteImages.push(request.url()); });
  const { panel } = await openSearch(page);
  const diagnose = panel.getByRole('button', { name: 'Test search', exact: true });
  await expect(diagnose).toBeEnabled();
  let withSources = true, securityPayload = true;
  const answer = 'Synthetic search answer\n  Keep indentation and line breaks.\n<script>window.searchAnswerExecuted=true</script>\n<img src="https://evil.example/track.png" onerror="window.searchAnswerExecuted=true">\n![tracking image](https://evil.example/markdown.png)\n' + 'long-unbroken-answer-'.repeat(35);
  const previewAnswer = 'The official Rust documentation mainly consists of The Rust Programming Language and the standard library API documentation.\n\nBeginners can start with the Rust Book and then look up standard library types and methods as needed.';
  await page.route('**/api/settings/search/test', (route) => route.fulfill({ json: { provider: 'gemini', query: 'Rust official documentation', tookMs: 23, untrusted: true,
    answer: securityPayload ? answer : previewAnswer,
    results: withSources ? [
      { title: 'Official Rust source', url: 'https://doc.rust-lang.org/book/', snippet: securityPayload ? '<img src="https://evil.example/snippet.png">Shown as text only' : 'Rust Book: from basic concepts to real projects.' },
      securityPayload ? { title: 'Unsafe protocol source', url: 'javascript:window.searchAnswerExecuted=true', snippet: '' }
        : { title: 'Rust standard library', url: 'https://doc.rust-lang.org/std/', snippet: 'API reference for standard library types, functions and modules.' },
    ] : [] } }));
  await diagnose.click();
  const answerText = panel.getByText(answer, { exact: true });
  await expect(answerText).toBeVisible(); expect(await answerText.textContent()).toBe(answer);
  await expect(answerText).toHaveCSS('white-space', 'pre-wrap');
  await expect(panel.getByText('Gemini · Answer generated · 2 sources · 23 ms', { exact: true })).toBeVisible();
  await expect(panel.getByText('23 ms', { exact: true })).toHaveCSS('white-space', 'nowrap');
  await expect(panel.getByRole('link', { name: 'Official Rust source', exact: true })).toHaveAttribute('href', 'https://doc.rust-lang.org/book/');
  await expect(panel.getByText('Unsafe protocol source', { exact: true }).locator('..')).not.toHaveAttribute('href');
  await expect(panel.locator('img, script')).toHaveCount(0);
  expect(await page.evaluate(() => 'searchAnswerExecuted' in window)).toBe(false); expect(remoteImages).toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  // Capture readable UI fixtures only after exercising the malicious answer above.
  securityPayload = false; await diagnose.click(); await expect(panel.getByText(previewAnswer, { exact: true })).toBeVisible();
  const resultCard = panel.locator('[aria-live="polite"]');
  for (const [device, width, height] of [['desktop', 1440, 1000], ['mobile', 390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await resultCard.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: `artifacts/search-13-gemini-result-${device}-${info.project.name}.png`, animations: 'disabled' });
    if (device === 'mobile') {
      await panel.evaluate((element) => element.scrollTo(0, element.scrollHeight));
      await page.screenshot({ path: `artifacts/search-13-gemini-sources-mobile-${info.project.name}.png`, animations: 'disabled' });
    }
  }
  withSources = false; await diagnose.click();
  await expect(panel.getByText('Gemini · Answer generated · 0 sources · 23 ms', { exact: true })).toBeVisible();
  await expect(panel.getByText('The service responded, but no matching results were found.', { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

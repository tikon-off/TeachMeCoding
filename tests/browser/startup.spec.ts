import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark'] as const) {
  test(`code loading respects the saved ${theme} theme, motion preference and mobile viewport`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light', reducedMotion: 'no-preference' });
    await page.addInitScript((selected) => localStorage.setItem('tmc-theme', selected), theme);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(/\/(?:src\/app\/workspace\.tsx(?:\?.*)?|assets\/workspace-[^/]+\.js)$/, async (route) => {
      await gate;
      await route.continue();
    });
    const loading = page.getByRole('main', { name: 'Loading application', exact: true });
    try {
      await page.goto('/', { waitUntil: 'domcontentloaded' });
      await expect(loading).toBeVisible();
      await expect(loading.getByRole('status')).toHaveText('Loading…');
      await expect(loading.getByText('TeachMeCoding', { exact: true })).toBeVisible();
      await expect(loading).toHaveCSS('background-color', theme === 'light' ? 'rgb(251, 251, 251)' : 'rgb(16, 16, 16)');
      await page.evaluate(() => document.fonts.ready);
      const brand = loading.locator('.code-loading-brand');
      const before = (await brand.boundingBox())!;
      expect(before.x + before.width / 2).toBeCloseTo(page.viewportSize()!.width / 2, 0);
      const dot = loading.locator('.code-loading-dots > span').first();
      const opacity = await dot.evaluate((el) => getComputedStyle(el).opacity);
      await expect.poll(() => dot.evaluate((el) => getComputedStyle(el).opacity)).not.toBe(opacity);
      const planes = loading.locator('.startup-light-plane');
      await expect(planes).toHaveCount(2);
      const light = planes.first().locator('span');
      await expect(light).toHaveCSS('animation-duration', '12s');
      await expect(planes.nth(1).locator('span')).toHaveCSS('animation-duration', '16s');
      const background = await light.evaluate((el) => getComputedStyle(el).transform);
      await expect.poll(() => light.evaluate((el) => getComputedStyle(el).transform)).not.toBe(background);
      await page.mouse.move(page.viewportSize()!.width * 0.85, page.viewportSize()!.height * 0.3);
      await expect.poll(() => planes.first().evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m41)).toBeCloseTo(5.6, 1);
      await expect.poll(() => planes.first().evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42)).toBeCloseTo(-2.4, 1);
      expect(await brand.boundingBox()).toEqual(before);
      await page.setViewportSize({ width: 390, height: 844 });
      await expect(loading.getByRole('status')).toBeInViewport();
      await expect(brand).toBeInViewport({ ratio: 1 });
      await expect(planes.first()).toHaveCSS('transform', 'none');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect.poll(() => loading.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
      await expect(loading.getByRole('status')).toHaveText('Loading…');
    } finally { release(); }
    await expect(loading).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'What would you like to learn?', exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test('renders connected startup page', async ({ page }, testInfo) => {
  await page.goto('/diagnostics');
  await expect(page.getByRole('heading', { name: 'TeachMeCoding' })).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Local service connected');
  await page.screenshot({ path: `artifacts/startup-${testInfo.project.name}.png` });
});

test('renders API failure without claiming a connection', async ({ page }, testInfo) => {
  await page.route('**/api/health', (route) => route.fulfill({ status: 503, body: '{}' }));
  await page.goto('/diagnostics');
  await expect(page.getByRole('status')).toContainText('Local service unavailable');
  await page.screenshot({ path: `artifacts/startup-error-${testInfo.project.name}.png` });
});

test('ships fonts, icons and theme styles without online resources', async ({ page }) => {
  const external: string[] = [];
  page.on('request', (request) => {
    if (!['127.0.0.1', 'localhost'].includes(new URL(request.url()).hostname)) external.push(request.url());
  });
  await page.goto('/diagnostics');
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return Promise.all([
      document.fonts.load('400 16px "Geist Variable"', 'TeachMeCoding'),
      document.fonts.load('400 16px "Geist Mono Variable"', 'fn main()'),
      document.fonts.load('400 16px "Noto Sans SC Variable"', 'Learning path'),
    ]).then((families) => families.map((family) => family.length));
  });
  expect(fonts.every((count) => count > 0)).toBe(true);
  await expect(page.getByText('Local runtime', { exact: true }).locator('svg.lucide')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Switch to dark theme', exact: true }).locator('svg.lucide')).toBeVisible();
  await expect(page.locator('body')).toHaveCSS('background-color', 'oklch(1 0 0)');
  for (const icon of ['/icon.svg', '/icon-light-32x32.png', '/icon-dark-32x32.png', '/apple-icon.png']) {
    expect((await page.request.get(icon)).ok()).toBe(true);
  }
  expect(external).toEqual([]);
});

test('same-origin browser can bootstrap a token and pass the protected check', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const denied = await fetch('/api/access/check', { method: 'POST' });
    const bootstrap = await fetch('/api/access', { headers: { 'X-TMC-Client': 'browser' } });
    const { token } = await bootstrap.json();
    const checked = await fetch('/api/access/check', { method: 'POST', headers: { 'X-TMC-Token': token } });
    return { denied: denied.status, bootstrap: bootstrap.status, checked: checked.status,
      result: await checked.json(), cache: bootstrap.headers.get('cache-control') };
  });
  expect(result).toEqual({ denied: 401, bootstrap: 200, checked: 200, result: { ok: true }, cache: 'no-store' });
});

test('external Origin and illegal Host are rejected through the actual entrypoint', async ({ request }) => {
  const origin = await request.get('/api/access', { headers: { Origin: 'https://evil.test', 'X-TMC-Client': 'browser' } });
  expect(origin.status()).toBe(403);
  expect(origin.headers()['access-control-allow-origin']).toBeUndefined();
  const host = await request.get('/api/health', { headers: { Host: 'evil.test' } });
  expect(host.status()).toBe(403);
});

test('neither production static serving nor Vite filesystem access serves root credentials', async ({ request }) => {
  const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
  const response = await request.get(`/@fs${envPath}`);
  expect([403, 404]).toContain(response.status());
  expect(await response.text()).not.toContain('OPENROUTER_API_KEY=');
});

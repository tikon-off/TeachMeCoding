import { readFileSync } from 'node:fs';
import { expect, test, type TestInfo } from '@playwright/test';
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

import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 1000 }, locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

// The deterministic test provider answers a message containing FETCH-APPROVAL by asking web_fetch for
// https://new-site.example/guide?topic=approval, a site that is not on the documentation list and was never typed or searched.
async function openUnitAgent(page: Page, goal: string) {
  await page.goto('/');
  await page.getByLabel('What would you like to learn?', { exact: true }).fill(goal);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByLabel('Learning space name', { exact: true })).toHaveValue(goal.slice(0, 80));
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const input = page.getByLabel('Ask Agent', { exact: true });
  await expect(input).toBeVisible();
  return { send: async (text: string) => { await input.fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click(); } };
}

test('a web page from a new site shows its full address, is fetched only after Allow site, and a rejection is a normal answer', async ({ page }, info) => {
  test.setTimeout(60000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { send } = await openUnitAgent(page, `Fetch approval ${info.project.name}`);
  await send('FETCH-APPROVAL first');
  const card = page.getByTestId('local-action').last();
  await expect(card.getByTestId('fetch-url')).toHaveText('https://new-site.example/guide?topic=approval');
  await expect(card).toContainText('Open web page');
  await expect(card.getByTestId('fetch-site')).toHaveText('Site: new-site.example');
  await expect(card).toContainText('The address is sent to the site');
  // The Agent keeps waiting: no page text has reached the conversation.
  await page.waitForTimeout(500);
  await expect(page.getByText('The fetch result was:')).toHaveCount(0);
  await page.screenshot({ path: `artifacts/fetch-approval-pending-${info.project.name}.png`, animations: 'disabled' });
  await card.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(card.getByRole('status')).toHaveText('Rejected');
  await expect(page.getByText(/The fetch result was: The learner rejected opening this web address/)).toBeVisible();
  await expect(page.getByText(/FETCHED-AFTER-APPROVAL/)).toHaveCount(0);
  // The same request in the next message asks again, and Allow site lets the page through.
  await send('FETCH-APPROVAL second');
  const second = page.getByTestId('local-action').last();
  await expect(second.getByRole('button', { name: 'Allow new-site.example', exact: true })).toBeEnabled();
  await second.getByRole('button', { name: 'Allow new-site.example', exact: true }).click();
  await expect(second.getByRole('status')).toHaveText('Allowed');
  await expect(page.getByText(/The fetch result was: .*FETCHED-AFTER-APPROVAL/)).toBeVisible();
  expect(errors).toEqual([]);
});

test('the auto-run switch lets the Agent open a new site without a question', async ({ page }, info) => {
  test.setTimeout(60000);
  const { send } = await openUnitAgent(page, `Fetch autonomy ${info.project.name}`);
  const autonomous = page.getByRole('switch', { name: 'Auto-run commands, web pages and tools', exact: true });
  await autonomous.click(); await expect(autonomous).toBeChecked();
  await send('FETCH-APPROVAL now');
  await expect(page.getByText(/The fetch result was: .*FETCHED-AFTER-APPROVAL/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allow new-site.example', exact: true })).toHaveCount(0);
  await autonomous.click(); await expect(autonomous).not.toBeChecked();
});

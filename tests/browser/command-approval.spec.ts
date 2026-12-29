import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 1000 }, locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

// The deterministic test provider answers a message containing COMMAND-APPROVAL by asking to run
// `echo approved > approval-marker.txt; echo RAN-AFTER-APPROVAL`, which is not on the read-only allowlist.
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
  return { input, send: async (text: string) => { await input.fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click(); } };
}

/** HTTP status of the marker file in the space's project folder: 404 until the command has run. */
async function markerStatus(page: Page, goal: string) {
  return page.evaluate(async (name) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token };
    const spaces = await (await fetch('/api/spaces', { headers })).json();
    const id = spaces.find((space: { name: string }) => space.name === name).id;
    return (await fetch(`/api/spaces/${id}/project/file?path=approval-marker.txt`, { headers })).status;
  }, goal);
}

test('a command outside the read-only allowlist waits for approval and runs only after Confirm', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `Command approval ${info.project.name}`;
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { send } = await openUnitAgent(page, goal);
  const autonomous = page.getByRole('switch', { name: 'Auto-run commands, web pages and tools', exact: true });
  await expect(autonomous).not.toBeChecked();
  await send('COMMAND-APPROVAL run it');
  const action = page.getByTestId('local-action').last();
  await expect(action).toContainText('echo approved > approval-marker.txt');
  await expect(action).toContainText('Write the approval marker file');
  await expect(action.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  // Nothing ran while the question is open, and the Agent is still waiting for the answer.
  await page.waitForTimeout(500);
  expect(await markerStatus(page, goal)).toBe(404);
  await expect(page.getByText('The command result was:')).toHaveCount(0);
  await page.screenshot({ path: `artifacts/command-approval-pending-${info.project.name}.png`, animations: 'disabled' });
  await action.getByRole('button', { name: 'Confirm execution', exact: true }).click();
  await expect(action.getByRole('status')).toHaveText('Executed');
  await expect(page.getByText('The command result was: RAN-AFTER-APPROVAL')).toBeVisible();
  expect(await markerStatus(page, goal)).toBe(200);
  expect(errors).toEqual([]);
});

test('rejecting a command runs nothing and the autonomous switch skips the question until it is turned off', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `Command autonomy ${info.project.name}`;
  const { send } = await openUnitAgent(page, goal);
  const autonomous = page.getByRole('switch', { name: 'Auto-run commands, web pages and tools', exact: true });
  await send('COMMAND-APPROVAL first');
  const action = page.getByTestId('local-action').last();
  await action.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(action.getByRole('status')).toHaveText('Rejected');
  await expect(page.getByText(/The command result was: The learner rejected this command/)).toBeVisible();
  expect(await markerStatus(page, goal)).toBe(404);
  // Autonomous: the same request runs at once, with no question, and the setting survives a reload.
  await autonomous.click(); await expect(autonomous).toBeChecked();
  await page.reload();
  const toggle = page.getByRole('button', { name: 'Agent', exact: true });
  await expect(page.getByRole('button', { name: 'Start Unit Assessment', exact: true })).toBeVisible();
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
  await expect(autonomous).toBeChecked();
  await send('COMMAND-APPROVAL second');
  await expect(page.getByText('The command result was: RAN-AFTER-APPROVAL').first()).toBeVisible();
  expect(await markerStatus(page, goal)).toBe(200);
  await expect(page.getByRole('button', { name: 'Confirm execution', exact: true })).toHaveCount(0);
  await autonomous.click(); await expect(autonomous).not.toBeChecked();
});

test('a command padded with blank lines is shown in full before Confirm', async ({ page }, info) => {
  test.setTimeout(60000);
  const { send } = await openUnitAgent(page, `Command lines ${info.project.name}`);
  await send('COMMAND-APPROVAL-LONG run it');
  const action = page.getByTestId('local-action').last();
  const text = action.getByTestId('command-text');
  await expect(text).toContainText('echo LAST-LINE-VISIBLE');
  await expect(action.getByRole('note')).toContainText('This command has 41 lines');
  // No inner scrolling and no height cap: the whole block is rendered, and its last line is inside the viewport's reach without scrolling the block.
  const box = await text.evaluate((node) => ({ clientHeight: node.clientHeight, scrollHeight: node.scrollHeight, overflowY: getComputedStyle(node).overflowY, maxHeight: getComputedStyle(node).maxHeight }));
  expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight + 1);
  expect(box.maxHeight).toBe('none');
  expect(box.overflowY).not.toBe('scroll'); expect(box.overflowY).not.toBe('auto');
  expect(box.clientHeight).toBeGreaterThan(40 * 20);
  await text.getByText('echo LAST-LINE-VISIBLE').scrollIntoViewIfNeeded();
  await expect(text.getByText('echo LAST-LINE-VISIBLE')).toBeInViewport();
  await expect(action.getByRole('button', { name: 'Reject', exact: true })).toBeEnabled();
  await action.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(action.getByRole('status')).toHaveText('Rejected');
});

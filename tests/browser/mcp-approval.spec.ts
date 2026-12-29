import { expect, test, type Page } from '@playwright/test';

test.use({ viewport: { width: 1440, height: 1000 }, locale: 'en-US', contextOptions: { reducedMotion: 'reduce' } });

// The deterministic test provider answers a message containing MCP-APPROVAL by calling the `subtract` tool of the `arithmetic`
// server with { left: 31, right: 14 }. That server is saved without the trust switch, so every call waits for the learner.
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

test('an MCP tool call shows its server, tool and arguments, runs only after Approve, and a rejection is a normal answer', async ({ page }, info) => {
  test.setTimeout(60000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { send } = await openUnitAgent(page, `MCP approval ${info.project.name}`);
  await send('MCP-APPROVAL first');
  const card = page.getByTestId('local-action').last();
  await expect(card).toContainText('Call MCP tool');
  await expect(card.getByTestId('tool-server')).toHaveText('Server: arithmetic');
  await expect(card.getByTestId('tool-name')).toHaveText('Tool: subtract');
  expect(JSON.parse(await card.getByTestId('tool-arguments').innerText())).toEqual({ left: 31, right: 14 });
  await expect(card.getByTestId('tool-arguments-size')).toHaveText(/^Arguments: \d+ characters$/);
  // The Agent keeps waiting: the tool has not run and no result has reached the conversation.
  await page.waitForTimeout(500);
  await expect(page.getByText('The tool result was:')).toHaveCount(0);
  await page.screenshot({ path: `artifacts/mcp-approval-pending-${info.project.name}.png`, animations: 'disabled' });
  await card.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(card.getByRole('status')).toHaveText('Rejected');
  await expect(page.getByText(/The tool result was: The learner rejected this MCP tool call/)).toBeVisible();
  await expect(page.getByText(/The tool result was: 17/)).toHaveCount(0);
  // The same request in the next message asks again, and Approve lets that one call run.
  await send('MCP-APPROVAL second');
  const second = page.getByTestId('local-action').last();
  await expect(second.getByRole('status')).toHaveCount(0);
  await second.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(second.getByRole('status')).toHaveText('Approved');
  await expect(page.getByText('The tool result was: 17')).toBeVisible();
  expect(errors).toEqual([]);
});

test('the auto-run switch lets the Agent call a tool of an untrusted server without a question', async ({ page }, info) => {
  test.setTimeout(60000);
  const { send } = await openUnitAgent(page, `MCP autonomy ${info.project.name}`);
  const autonomous = page.getByRole('switch', { name: 'Auto-run commands, web pages and tools', exact: true });
  await autonomous.click(); await expect(autonomous).toBeChecked();
  await send('MCP-APPROVAL now');
  await expect(page.getByText('The tool result was: 17')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0);
  await autonomous.click(); await expect(autonomous).not.toBeChecked();
});

test('a long call is shown whole in a scrolling area with its size, and invisible characters are written out', async ({ page }, info) => {
  test.setTimeout(60000);
  const { send } = await openUnitAgent(page, `MCP long ${info.project.name}`);
  await send('MCP-APPROVAL-LONG first');
  const card = page.getByTestId('local-action').last();
  const area = card.getByTestId('tool-arguments');
  await expect(card.getByTestId('tool-arguments-size')).toHaveText(/^Arguments: 30,\d{3} characters$/);
  // The area scrolls instead of being cut: its text still ends with the last key, and nothing says that a part is hidden.
  expect(await area.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  const text = await area.evaluate((element) => element.textContent ?? '');
  expect(text).toContain('"last": "LAST-ARGUMENT-VISIBLE"');
  expect(text).toContain('"note": "cafe\\u{fe0f}\\u{202e}"');
  expect(text).not.toMatch(/not shown/);
  expect(text).not.toMatch(/[\ufe0f\u202e]/);
  await area.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/mcp-approval-long-${info.project.name}.png`, animations: 'disabled' });
  await card.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(card.getByRole('status')).toHaveText('Rejected');
});

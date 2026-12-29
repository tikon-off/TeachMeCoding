import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { McpSettings } from '../../packages/contracts/src/settings';
import type { seedWorkspaces } from '../seed-workspaces';

test('MCP HTTP form, JSON, cancellation and credentials work in both themes and mobile', async ({ page }, info) => {
  const requests: { method: string; authorization?: string }[] = [];
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    let body = ''; for await (const part of req) body += part;
    const message = JSON.parse(body);
    requests.push({ method: message.method, authorization: req.headers.authorization });
    if (req.headers.authorization !== 'Bearer synthetic-form-secret') { res.writeHead(401).end(); return; }
    if (!('id' in message)) { res.writeHead(202).end(); return; }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'http-form-fixture', version: '1' } }
      : { tools: [{ name: 'lookup', description: 'Look up synthetic documentation.', inputSchema: { type: 'object', properties: {} } }] };
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture did not bind a TCP port.');
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByRole('button', { name: 'Application settings', exact: true }).click();
    const settings = page.getByRole('region', { name: 'Application settings', exact: true });
    await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
    const add = settings.getByRole('button', { name: 'Add MCP Server', exact: true });
    const dialog = page.getByRole('dialog');
    await add.click();
    // Merely inspecting the initial JSON must not trap an incomplete form in JSON mode.
    await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
    await dialog.getByRole('tab', { name: 'Form', exact: true }).click();
    await expect(dialog.getByLabel('Launch command', { exact: true })).toBeVisible();
    await dialog.getByLabel('Server name', { exact: true }).fill('cancelled-draft');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();
    await expect(settings.getByRole('heading', { name: 'cancelled-draft', exact: true })).toHaveCount(0);

    await add.click();
    await dialog.getByLabel('Server name', { exact: true }).fill('remote-docs');
    await dialog.getByLabel('Launch command', { exact: true }).fill('node');
    await dialog.getByLabel('Launch arguments', { exact: true }).fill('one argument with spaces\n\nlast');
    await dialog.getByRole('tab', { name: 'Remote address (HTTP)', exact: true }).click();
    await dialog.getByLabel('Server address', { exact: true }).fill(url);
    await dialog.getByRole('button', { name: 'Add header', exact: true }).click();
    await dialog.getByLabel('Name of header 1', { exact: true }).fill('Authorization');
    await dialog.getByLabel('Value of header 1', { exact: true }).fill('Bearer synthetic-form-secret');
    await dialog.getByRole('tab', { name: 'Local process (stdio)', exact: true }).click();
    await expect(dialog.getByLabel('Launch arguments', { exact: true })).toHaveValue('one argument with spaces\n\nlast');
    await dialog.getByRole('tab', { name: 'Remote address (HTTP)', exact: true }).click();
    await dialog.getByRole('button', { name: /Advanced configuration/ }).click();
    await dialog.getByLabel('Request timeout (seconds)', { exact: true }).fill('12.5');
    await page.screenshot({ path: `artifacts/mcp-add-http-light-${info.project.name}.png`, animations: 'disabled' });
    await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
    const json = dialog.getByLabel('Server configuration JSON', { exact: true });
    expect(JSON.parse(await json.inputValue())).toEqual({ type: 'http', url, headers: { Authorization: 'Bearer synthetic-form-secret' }, timeout: 12.5, enabled: true });
    await dialog.getByRole('tab', { name: 'Form', exact: true }).click();
    await dialog.getByLabel('Value of header 1', { exact: true }).fill('Bearer ${HTTP_TOKEN}');
    await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
    await expect(dialog.getByText('Environment references such as ${VAR} are no longer supported. Edit this server and enter the actual values.', { exact: true })).toBeVisible();
    await expect(dialog.getByLabel('Value of header 1', { exact: true })).toHaveValue('Bearer ${HTTP_TOKEN}');
    expect(requests).toEqual([]);
    await page.screenshot({ path: `artifacts/mcp-environment-reference-error-${info.project.name}.png`, animations: 'disabled' });
    await dialog.getByLabel('Value of header 1', { exact: true }).fill('Bearer synthetic-form-secret');
    await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(settings.getByText('Connected', { exact: true })).toBeVisible();
    await expect(settings.getByText('1 tool', { exact: true })).toBeVisible();
    await expect(settings.getByText('lookup', { exact: true })).toHaveCount(0);
    expect(requests.map((request) => request.method)).toContain('tools/list');
    expect(requests.every((request) => request.authorization === 'Bearer synthetic-form-secret')).toBe(true);
    await page.screenshot({ path: `artifacts/mcp-list-light-${info.project.name}.png`, animations: 'disabled' });
    await settings.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
    await page.screenshot({ path: `artifacts/mcp-list-dark-${info.project.name}.png`, animations: 'disabled' });

    const menu = settings.getByRole('button', { name: 'Configure remote-docs', exact: true });
    await menu.click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(dialog.getByLabel('Value of header 1', { exact: true })).toHaveValue('••••••••');
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(menu).toBeFocused();
    await add.click();
    await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
    await json.fill(JSON.stringify({ mcpServers: { one: { command: 'node' }, two: { command: 'node' } } }));
    await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
    await expect(dialog.getByText(/must contain only one server/)).toBeVisible();
    await json.fill(JSON.stringify({ mcpServers: { 'remote-docs': { url, enabled: false } } }));
    await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
    await expect(dialog.getByText('An MCP server with this name already exists. Choose another name.', { exact: true })).toBeVisible();
    expect(JSON.parse(await json.inputValue()).mcpServers['remote-docs'].url).toBe(url);
    await page.keyboard.press('Escape');
    expect(JSON.parse(readFileSync(join(seed.root, 'mcp.json'), 'utf8')).mcpServers['remote-docs'].headers.Authorization).toBe('Bearer synthetic-form-secret');

    await page.setViewportSize({ width: 390, height: 844 });
    await add.click();
    await dialog.getByLabel('Server name', { exact: true }).fill('local-files');
    await dialog.getByLabel('Launch command', { exact: true }).fill('npx');
    await dialog.getByRole('button', { name: /Advanced configuration/ }).click();
    await dialog.getByRole('button', { name: 'Add environment variable', exact: true }).click();
    await dialog.getByLabel('Name of environment variable 1', { exact: true }).fill('TOKEN');
    await dialog.getByLabel('Value of environment variable 1', { exact: true }).fill('synthetic-mobile-value');
    await dialog.getByLabel('Request timeout (seconds)', { exact: true }).scrollIntoViewIfNeeded();
    expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    const title = await dialog.getByRole('heading', { name: 'Add MCP Server', exact: true }).boundingBox();
    expect(title!.y).toBeGreaterThanOrEqual(16);
    const input = await dialog.getByLabel('Request timeout (seconds)', { exact: true }).boundingBox();
    const footerTop = await dialog.locator('[data-slot="dialog-footer"]').boundingBox();
    expect(input!.y + input!.height).toBeLessThanOrEqual(footerTop!.y);
    const footer = dialog.getByRole('button', { name: 'Add server', exact: true });
    expect((await footer.boundingBox())!.y + (await footer.boundingBox())!.height).toBeLessThanOrEqual(844);
    await page.screenshot({ path: `artifacts/mcp-add-advanced-mobile-dark-${info.project.name}.png`, animations: 'disabled' });
    await page.keyboard.press('Escape');
    await menu.click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await page.screenshot({ path: `artifacts/mcp-delete-mobile-dark-${info.project.name}.png`, animations: 'disabled' });
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(settings.getByRole('heading', { name: 'remote-docs', exact: true })).toBeVisible();
    await menu.click();
    await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await dialog.getByRole('button', { name: 'Delete server', exact: true }).click();
    await expect(settings.getByText('No MCP servers configured yet.', { exact: true })).toBeVisible();
  } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
});

test('MCP failed writes retain configuration and drafts, while late polling cannot undo a toggle', async ({ page }) => {
  const initial: McpSettings = { configuration: { mcpServers: { docs: { command: 'node', enabled: true } } },
    servers: [{ name: 'docs', state: 'connected', error: null, tools: [] }] };
  let settings = initial, gets = 0, failed = true, hold = false, held = false, delivered = false;
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/settings/mcp**', async (route) => {
    if (route.request().method() === 'GET') {
      gets++;
      if (hold && !held) { held = true; await waiting; await route.fulfill({ json: initial }); delivered = true; return; }
      return route.fulfill({ json: settings });
    }
    if (failed) return route.fulfill({ status: 503, json: { code: 'SETTINGS_READ_FAILED' } });
    const input = route.request().postDataJSON();
    settings = { configuration: { mcpServers: { docs: input.configuration } }, servers: [{ ...initial.servers[0]!, state: 'disabled' }] };
    return route.fulfill({ json: settings });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const region = page.getByRole('region', { name: 'Application settings', exact: true });
  await region.getByRole('tab', { name: 'MCP', exact: true }).click();
  await region.getByRole('button', { name: 'Configure docs', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Server name', { exact: true }).fill('unsaved-docs');
  await dialog.getByLabel('Launch command', { exact: true }).fill('unsaved-command');
  const before = gets;
  await expect.poll(() => gets).toBeGreaterThan(before);
  await expect(dialog.getByLabel('Server name', { exact: true })).toHaveValue('unsaved-docs');
  await expect(dialog.getByLabel('Launch command', { exact: true })).toHaveValue('unsaved-command');
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible();
  await expect(dialog.getByLabel('Launch command', { exact: true })).toHaveValue('unsaved-command');
  await page.keyboard.press('Escape');
  const toggle = region.getByRole('switch', { name: 'Enable docs', exact: true });
  await toggle.focus(); await page.keyboard.press('Space');
  await expect(region.getByText('Unable to save or read settings. Check data directory permissions and configuration files.', { exact: true })).toBeVisible();
  await expect(toggle).toBeChecked();
  hold = true;
  await expect.poll(() => held).toBe(true);
  failed = false;
  await toggle.focus(); await page.keyboard.press('Space');
  await expect(toggle).not.toBeChecked();
  await expect(region.getByText('Disabled', { exact: true })).toBeVisible();
  release();
  await expect.poll(() => delivered).toBe(true);
  await page.waitForTimeout(200); // Allow the deliberately stale response to reach React.
  await expect(toggle).not.toBeChecked();
  await expect(region.getByText('Disabled', { exact: true })).toBeVisible();
});

test('the trust switch of an MCP server is off by default, is saved with the server and can be turned off again', async ({ page }, info) => {
  const seed = JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
  const saved = () => JSON.parse(readFileSync(join(seed.root, 'mcp.json'), 'utf8')).mcpServers['trust-check'] as { trusted?: boolean; enabled?: boolean };
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  await expect(settings.getByText('Before each call, the Agent waits for your approval unless the server is set to run tools without asking.')).toBeVisible();
  const dialog = page.getByRole('dialog');
  await settings.getByRole('button', { name: 'Add MCP Server', exact: true }).click();
  await dialog.getByLabel('Server name', { exact: true }).fill('trust-check');
  await dialog.getByLabel('Launch command', { exact: true }).fill('node');
  await dialog.getByRole('switch', { name: 'Enable after adding', exact: true }).click(); // Keep the server from starting.
  const trusted = dialog.getByRole('switch', { name: 'Run tools without asking', exact: true });
  await expect(trusted).not.toBeChecked();
  await page.screenshot({ path: `artifacts/mcp-trust-off-${info.project.name}.png`, animations: 'disabled' });
  await trusted.click(); await expect(trusted).toBeChecked();
  await dialog.getByRole('tab', { name: 'JSON', exact: true }).click();
  expect(JSON.parse(await dialog.getByLabel('Server configuration JSON', { exact: true }).inputValue()).trusted).toBe(true);
  await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => saved()?.trusted).toBe(true);
  // The setting comes back from the host after a reload.
  await page.reload();
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  await settings.getByRole('button', { name: 'Configure trust-check', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(trusted).toBeChecked();
  await trusted.click(); await expect(trusted).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => saved()?.trusted).toBeUndefined();
  expect(saved().enabled).toBe(false);
  await settings.getByRole('button', { name: 'Configure trust-check', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  await expect(trusted).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Trust belongs to the program that was trusted: changing the launch command saves the server untrusted, and the switch shows it.
  const edit = async () => {
    await settings.getByRole('button', { name: 'Configure trust-check', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Edit', exact: true }).click();
  };
  await edit();
  await trusted.click(); await expect(trusted).toBeChecked();
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => saved()?.trusted).toBe(true);
  await edit();
  await expect(trusted).toBeChecked();
  await dialog.getByLabel('Launch command', { exact: true }).fill('deno');
  await expect(trusted).toBeChecked(); // Still the old choice until it is saved.
  await dialog.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => (saved() as { command?: string }).command).toBe('deno');
  expect(saved().trusted).toBeUndefined();
  await edit();
  await expect(trusted).not.toBeChecked();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await settings.getByRole('button', { name: 'Configure trust-check', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete server', exact: true }).click();
  await expect(settings.getByText('No MCP servers configured yet.', { exact: true })).toBeVisible();
});

test('a server name that is too long to show on the approval card is refused in the dialog with a short message', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Application settings', exact: true });
  await settings.getByRole('tab', { name: 'MCP', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await settings.getByRole('button', { name: 'Add MCP Server', exact: true }).click();
  await dialog.getByLabel('Server name', { exact: true }).fill('n'.repeat(201));
  await dialog.getByLabel('Launch command', { exact: true }).fill('node');
  await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
  await expect(dialog.getByText('The server name can be at most 200 characters long.', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/too_big|ZodError|\[\{/)).toHaveCount(0);
  await dialog.getByLabel('Server name', { exact: true }).fill('n'.repeat(200));
  await dialog.getByRole('button', { name: 'Add server', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(settings.getByRole('heading', { name: 'n'.repeat(200), exact: true })).toBeVisible();
  await settings.getByRole('button', { name: `Configure ${'n'.repeat(200)}`, exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await dialog.getByRole('button', { name: 'Delete server', exact: true }).click();
  await expect(settings.getByText('No MCP servers configured yet.', { exact: true })).toBeVisible();
});

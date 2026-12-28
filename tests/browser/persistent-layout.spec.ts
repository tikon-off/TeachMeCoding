import { readFileSync } from 'node:fs';
import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import type { seedWorkspaces } from '../seed-workspaces';

test.use({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } });
const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
const spaceCard = (page: Page, name: string) => page.locator('[data-slot="card"]').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: name }) });
async function box(locator: Locator) {
  await expect(locator).toBeVisible();
  return (await locator.boundingBox())!;
}
async function capture(page: Page, info: TestInfo, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(1439, 999);
  await page.screenshot({ path: `artifacts/persistent-layout-${name}-${info.project.name}.png`, animations: 'disabled' });
}

test('real home and intake retain the approved hero, space cards and conversation-summary layout', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('.app-layout footer')).toHaveCount(0);
  await expect(page.getByTestId('workspace-notice')).toHaveCount(0);
  await expect(page.locator('.app-layout > .min-h-dvh')).toHaveCSS('min-height', '1000px');
  const hero = await box(page.locator('.learning-entry'));
  const heading = await box(page.getByRole('heading', { name: 'What would you like to learn today?' }));
  expect(Math.abs(heading.x + heading.width / 2 - 720)).toBeLessThan(2);
  expect(hero.height).toBeGreaterThan(850);
  await expect(page.locator('.startup-field')).toBeVisible();
  await expect(page.locator('.learning-content p')).toHaveText('Keep your learning path, lessons, conversations, practice code, and assessments in one space. Each goal moves at its own pace, ready whenever you return.');
  const prompt = await box(page.locator('.startup-prompt > [data-slot="input-group"]'));
  expect(prompt.width).toBe(640);
  expect(prompt.height).toBeGreaterThanOrEqual(110);
  expect(prompt.height).toBeLessThan(150);
  await capture(page, info, 'home');
  await page.getByRole('button', { name: 'Learning spaces', exact: true }).click();
  await expect(spaceCard(page, 'Storage check Rust')).toBeVisible();
  const rustCard = await box(spaceCard(page, 'Storage check Rust'));
  const pythonCard = await box(spaceCard(page, 'Another Python space'));
  expect(rustCard.width).toBeGreaterThan(350);
  expect(Math.abs(rustCard.width - pythonCard.width)).toBeLessThan(1);
  await capture(page, info, 'spaces');

  await page.goto(`/?space=${seed(info).otherId}`);
  // Original intake uses a chat div beside a Card, not the unit Agent aside/region.
  const summaryCard = page.locator('[data-slot="card"][aria-labelledby="req-title"]');
  const intake = page.locator('.grid').filter({ has: summaryCard });
  const conversation = await box(intake.locator(':scope > div').filter({ has: page.getByRole('textbox', { name: 'Reply to Agent', exact: true }) }));
  const summary = await box(summaryCard);
  expect(conversation.x + conversation.width).toBeLessThanOrEqual(summary.x);
  expect(summary.width).toBeGreaterThanOrEqual(375);
  expect(summary.width).toBeLessThanOrEqual(385);
  expect(conversation.width).toBeGreaterThan(650);
  await expect(page.getByRole('button', { name: 'Confirm learning requirements', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Modify', exact: true })).toBeVisible();
  await capture(page, info, 'requirements');
});

test('real route and IDE retain timeline, full-height tree, split editor and visible fullscreen Agent', async ({ page }, info) => {
  const data = seed(info);
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  await expect(page.locator('.app-layout footer')).toHaveCount(0);
  await expect(page.locator('.app-layout > .h-dvh')).toHaveCSS('height', '1000px');
  const stage = page.getByRole('region', { name: /Stage 1.*Language basics/ });
  await expect(stage).toBeVisible();
  await expect(stage.locator(':scope > ol > li')).toHaveCount(2);
  const route = await box(page.getByRole('main').locator('.max-w-4xl'));
  expect(route.x).toBeLessThan(120); // No unrelated project/navigation sidebar on the route.
  expect(route.width).toBeGreaterThan(850);
  await capture(page, info, 'route');

  await stage.locator('li').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: 'Ownership and borrowing' }) }).getByRole('button', { name: /^(Enter|Continue|Review)$/ }).click();
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  const projectTree = page.getByRole('tree', { name: 'Project file tree', exact: true });
  await page.getByRole('button', { name: 'Project files', exact: true }).click();
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).fill('layout');
  await page.getByRole('textbox', { name: 'Folder name', exact: true }).press('Enter');
  await expect(projectTree.getByRole('treeitem', { name: 'layout', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New file', exact: true }).click();
  await page.getByRole('textbox', { name: 'File name', exact: true }).fill('layout.rs');
  await page.getByRole('textbox', { name: 'File name', exact: true }).press('Enter');
  await expect(projectTree.getByRole('treeitem', { name: 'layout.rs', exact: true })).toHaveAttribute('data-entry-id', 'layout/layout.rs');
  await expect(projectTree.getByRole('treeitem', { name: 'layout.rs', exact: true })).toHaveAttribute('aria-level', '2');
  const code = page.getByRole('textbox', { name: 'Edit layout.rs', exact: true });
  const draft = page.getByRole('textbox', { name: 'Ask Agent', exact: true });
  const ide = page.getByRole('region', { name: 'IDE and terminal', exact: true });
  // The original resizable panel now contains the actual xterm input, not a fixture log.
  const terminalInput = page.getByRole('textbox', { name: 'Local terminal input', exact: true });
  const terminalPanel = ide.locator('[data-slot="resizable-panel"]').filter({ has: terminalInput });
  await code.fill('fn main() {\n    println!("local project");\n}\n');
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save file', exact: true })).toHaveCount(0);
  const tree = await box(page.getByRole('complementary', { name: 'Unit materials' }));
  const editor = await box(code);
  const terminal = await box(terminalPanel);
  expect(tree.width).toBeGreaterThanOrEqual(235);
  expect(tree.width).toBeLessThanOrEqual(245);
  expect(tree.y).toBeLessThan(65);
  expect(tree.y + tree.height).toBeGreaterThan(960);
  expect(terminal.x).toBeGreaterThan(editor.x);
  expect(Math.abs(terminal.y - editor.y)).toBeLessThan(100);
  await expect(terminalInput).toBeEnabled();
  await capture(page, info, 'ide-normal');

  const chat = page.getByRole('complementary', { name: 'Agent', exact: true });
  await page.getByRole('separator', { name: 'Resize conversation panel', exact: true }).press('ArrowLeft');
  await expect.poll(async () => (await box(chat)).width).toBeGreaterThan(389);
  const chatWidth = (await box(chat)).width;
  const initialHeight = (await box(ide)).height;
  await page.getByRole('separator', { name: 'Resize IDE height' }).press('ArrowUp');
  await expect.poll(async () => (await box(ide)).height).toBeGreaterThan(initialHeight + 5);
  const normalHeight = (await box(ide)).height;
  await code.fill('// unsaved local edit');
  await draft.fill('Keep this unit draft');
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await expect(code).toHaveText('// unsaved local edit', { useInnerText: true });
  await expect(draft).toHaveValue('Keep this unit draft');
  const fullscreenEditor = await box(code);
  const fullscreenTerminal = await box(terminalPanel);
  const agent = await box(page.getByRole('complementary', { name: 'Agent', exact: true }));
  expect(fullscreenTerminal.y).toBeGreaterThan(fullscreenEditor.y + fullscreenEditor.height);
  expect(agent.x).toBeGreaterThan(fullscreenEditor.x + fullscreenEditor.width - 2);
  expect(agent.width).toBeCloseTo(chatWidth, 0);
  await capture(page, info, 'ide-fullscreen');
  await page.getByRole('button', { name: 'View Lesson', exact: true }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Current Lesson', exact: true })).toBeVisible();
  await expect(drawer.getByRole('heading', { name: 'Ownership and borrowing', exact: true })).toBeVisible();
  await capture(page, info, 'lesson-drawer');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  await expect(ide).toBeVisible();
  await expect(page.getByRole('button', { name: 'Exit fullscreen', exact: true })).toBeVisible();
  await expect(code).toHaveText('// unsaved local edit', { useInnerText: true });
  await expect(draft).toHaveValue('Keep this unit draft');
  // Esc leaves fullscreen for the split IDE it was entered from.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Fullscreen IDE', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'IDE and terminal', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await box(ide)).height).toBeCloseTo(normalHeight, 0);
  await page.getByRole('button', { name: 'Storage check Rust', exact: true }).click();
  await page.getByRole('menuitem', { name: 'All Learning spaces', exact: true }).click();
  await spaceCard(page, 'Another Python space').getByRole('button', { name: 'Continue learning', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Reply to Agent', exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Back to all Learning spaces', exact: true }).click();
  await spaceCard(page, 'Storage check Rust').getByRole('button', { name: 'Continue learning', exact: true }).click();
  await expect(code).toHaveText('// unsaved local edit', { useInnerText: true });
  await expect(draft).toHaveValue('Keep this unit draft');
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  await expect(page.getByLabel('Conversation draft state', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save conversation', exact: true })).toHaveCount(0);
  await expect.poll(async () => (await box(ide)).height).toBeCloseTo(normalHeight, 0);
  await expect.poll(async () => (await box(chat)).width).toBeCloseTo(chatWidth, 0);
});

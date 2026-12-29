import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { SessionDetail, UnitDetail, Workspace } from '../../packages/contracts/src/workspace';
import { seedRouteReview, type seedWorkspaces } from '../seed-workspaces';

test.use({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light' });
const seed = (info: TestInfo) => JSON.parse(readFileSync(`artifacts/browser-${info.project.name}.json`, 'utf8')) as ReturnType<typeof seedWorkspaces>;
const shot = (page: Page, info: TestInfo, name: string) => page.screenshot({ path: `artifacts/persistent-${name}-${info.project.name}.png` });
const visible = (page: Page, label: string) => page.getByRole('textbox', { name: label, exact: true }).filter({ visible: true });
const spaceCard = (page: Page, name: string) => page.locator('[data-slot="card"]').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: name }) });
const composer = (page: Page) => page.getByRole('complementary', { name: 'Agent', exact: true }).locator('form');
const sessionMenu = (page: Page) => page.getByRole('button', { name: 'Switch conversation', exact: true });

async function expectTemporaryComposer(page: Page) {
  await expect(page.getByRole('button', { name: 'Save conversation', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Conversation draft state', { exact: true })).toHaveCount(0);
}

async function enterUnit(page: Page, title: string) {
  const row = page.getByRole('main').locator('li').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: title }) });
  await row.getByRole('button', { name: /^(Enter|Continue|Review)$/ }).click();
  await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
}

async function goRoute(page: Page) {
  await page.getByRole('navigation', { name: 'Learning space navigation' }).getByRole('button', { name: 'Learning path', exact: true }).click();
}

async function saveAssessment(page: Page) {
  const save = page.getByRole('button', { name: 'Save answer draft', exact: true });
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.getByRole('main').getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  await expect(save).toBeDisabled();
}

test('spaces and sent messages persist while unsent input is temporary and retries preserve newer edits', async ({ page }, info) => {
  await page.goto('/');
  const goal = `learning persistence ${info.project.name}`;
  await visible(page, 'What would you like to learn?').fill(goal);
  let dropped = false;
  await page.route('**/api/spaces', async (route) => {
    if (route.request().method() === 'POST' && !dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(visible(page, 'What would you like to learn?')).toHaveValue(goal);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(visible(page, 'Learning space name')).toHaveValue(goal);
  await expect(page.locator('[data-slot="card-title"]').filter({ hasText: /^Learning requirements$/ })).toBeVisible();
  await expect(page).toHaveURL(/[?&]space=/);
  const url = page.url();
  const name = `${goal} · named`;
  await visible(page, 'Learning space name').fill(name);
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith('/name') && response.ok()),
    visible(page, 'Learning space name').press('Tab'),
  ]);
  await expect(page.getByText(goal, { exact: true })).toHaveCount(1);
  await expect(page.getByText('No requirements yet.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm learning requirements', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await visible(page, 'Question 1').fill('What do you want to understand?');
  await visible(page, 'Answer 1').fill('Understand the lifecycle of persisted data');
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await visible(page, 'Question 2').fill('Existing experience?');
  await visible(page, 'Answer 2').fill('Python basics, no Rust yet');
  await expect(page.getByRole('button', { name: 'Confirm learning requirements', exact: true })).toBeDisabled();
  // The requirement editor is unmounted, but its unsaved values belong to the provider.
  await page.getByRole('button', { name: 'Back to all Learning spaces', exact: true }).click();
  // Match the original goal too: a duplicate created by retry must not hide behind the rename.
  await expect(spaceCard(page, goal)).toHaveCount(1);
  await spaceCard(page, name).getByRole('button', { name: 'Continue learning', exact: true }).click();
  await expect(visible(page, 'Answer 2')).toHaveValue('Python basics, no Rust yet');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Python basics, no Rust yet', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm learning requirements', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Learning requirements confirmed', exact: true })).toBeDisabled();
  await visible(page, 'Reply to Agent').fill('Independently saved requirement question');
  await expectTemporaryComposer(page);
  await shot(page, info, 'requirements');
  await page.reload();
  await expect(visible(page, 'Learning space name')).toHaveValue(name);
  await expect(page.getByRole('button', { name: 'Learning requirements confirmed', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await expect(visible(page, 'Answer 2')).toHaveValue('Python basics, no Rust yet');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(visible(page, 'Reply to Agent')).toHaveValue('');
  await visible(page, 'Reply to Agent').fill('Independently saved requirement question');
  let messageDropped = false;
  await page.route('**/sessions/*/messages', async (route) => {
    if (!messageDropped) { messageDropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await page.getByRole('button', { name: 'Save question', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(visible(page, 'Reply to Agent')).toHaveValue('Independently saved requirement question');
  await visible(page, 'Reply to Agent').fill('New draft written during the retry');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('Independently saved requirement question', { exact: true })).toHaveCount(1);
  await expect(visible(page, 'Reply to Agent')).toHaveValue('New draft written during the retry');
  await expectTemporaryComposer(page);
  await page.getByRole('button', { name: 'View Learning path', exact: true }).click();
  await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
  await expect(page.getByText('No Learning path yet', { exact: true })).toBeVisible();
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(page.getByText('Independently saved requirement question', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name, exact: true }).click();
  await page.getByRole('menuitem', { name: 'All Learning spaces', exact: true }).click();
  await expect(spaceCard(page, name)).toHaveCount(1);
  await spaceCard(page, 'Another Python space').getByRole('button', { name: 'Continue learning', exact: true }).click();
  await expect(visible(page, 'Reply to Agent')).toHaveValue('');
  await page.goto(url);
  await expect(page.getByText('Independently saved requirement question', { exact: true })).toHaveCount(1);
  await expect(visible(page, 'Reply to Agent')).toHaveValue('');
});

test('a delayed requirement response preserves sessions created while saving', async ({ page }, info) => {
  // Use an independent intake so this confirmation cannot change another test's fixture.
  await page.goto('/');
  await visible(page, 'What would you like to learn?').fill(`delayed requirement save ${info.project.name}`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await visible(page, 'Question 1').fill('What do you want to learn?');
  await visible(page, 'Answer 1').fill('Learn saving and conversation isolation');
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await visible(page, 'Question 2').fill('What should happen while saving?');
  await visible(page, 'Answer 2').fill('Keep creating conversations while saving');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'Keep creating conversations while saving', exact: true })).toBeVisible();
  let release!: () => void;
  let received!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const responseReceived = new Promise<void>((resolve) => { received = resolve; });
  await page.route('**/api/spaces/*/requirement', async (route) => {
    const response = await route.fetch(); received(); await held; await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Confirm learning requirements', exact: true }).click();
    await responseReceived;
    await expect(page.getByRole('button', { name: 'Confirm learning requirements', exact: true })).toBeDisabled();
    await sessionMenu(page).click();
    await expect(page.getByRole('menuitem')).toHaveCount(2); // One intake session plus the new-session action.
    await page.getByRole('menuitem', { name: 'New conversation', exact: true }).click();
    await expect(page.getByRole('menu')).toBeHidden();
    await expect(sessionMenu(page)).toHaveText('New conversation');
    await visible(page, 'Reply to Agent').fill('Draft of a new conversation before the response returns');
    await sessionMenu(page).click();
    await expect(page.getByRole('menuitem')).toHaveCount(3);
    await expect(page.getByRole('menuitem', { name: /^New conversation./ })).toContainText('No messages yet');
    await expect(sessionMenu(page)).toHaveAttribute('aria-expanded', 'true');
    await page.getByRole('menuitem').first().press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    release();
    await expect(page.getByRole('button', { name: 'Learning requirements confirmed', exact: true })).toBeDisabled();
    await expect(sessionMenu(page)).toHaveText('New conversation');
    await expect(visible(page, 'Reply to Agent')).toHaveValue('Draft of a new conversation before the response returns');
    await expectTemporaryComposer(page);
    await page.reload();
    await expect(sessionMenu(page)).toHaveText('New conversation');
    await expect(visible(page, 'Reply to Agent')).toHaveValue('');
    await sessionMenu(page).click();
    await expect(page.getByRole('menuitem')).toHaveCount(3);
    await shot(page, info, 'session-menu');
    await page.getByRole('menuitem', { name: /^Learning requirements/ }).click();
    await expect(visible(page, 'Reply to Agent')).toHaveValue('');
  } finally { release(); }
});

test('unit sessions, references, assessment drafts and historical records stay scoped', async ({ page }, info) => {
  const data = seed(info);
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  await enterUnit(page, 'Ownership and borrowing');
  const passage = page.locator('.lesson-prose p').filter({ hasText: /^This is the acceptance lesson for Ownership and borrowing.$/ });
  await expect(passage).toBeVisible();
  await passage.evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Ask Agent', exact: true }).click();
  await expect(composer(page)).toContainText('Ownership and borrowing · Lesson');
  await expect(composer(page)).toContainText('This is the acceptance lesson for Ownership and borrowing.');
  await visible(page, 'Ask Agent').fill('A question about borrowing');
  await expectTemporaryComposer(page);
  await page.getByRole('button', { name: /^(Start Unit Assessment|Continue Assessment)$/ }).click();
  await visible(page, 'Your answer').fill('Unit one explanation');
  await visible(page, 'Edit Code answer').fill('// unit one code');
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Submit Assessment', exact: true })).toBeDisabled();
  await saveAssessment(page);
  await page.getByRole('button', { name: 'Back to Unit (answers are preserved)', exact: true }).click();
  await goRoute(page);
  await enterUnit(page, 'Error handling');
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await goRoute(page);
  await enterUnit(page, 'Ownership and borrowing');
  await expect(visible(page, 'Ask Agent')).toHaveValue('A question about borrowing');
  await expect(composer(page)).toContainText('Ownership and borrowing · Lesson');
  await goRoute(page);
  await enterUnit(page, 'Error handling');
  await page.getByRole('button', { name: /^(Start Unit Assessment|Continue Assessment)$/ }).click();
  await expect(visible(page, 'Your answer')).toHaveValue('');
  await visible(page, 'Your answer').fill('Unit two explanation');
  await visible(page, 'Edit Code answer').fill('// unit two code');
  await saveAssessment(page);
  await page.reload();
  await expect(visible(page, 'Your answer')).toHaveValue('Unit two explanation');
  await expect(visible(page, 'Edit Code answer')).toHaveText('// unit two code', { useInnerText: true });
  await page.getByRole('button', { name: 'Back to Unit (answers are preserved)', exact: true }).click();
  await goRoute(page);
  await enterUnit(page, 'Ownership and borrowing');
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await visible(page, 'Ask Agent').fill('A question about borrowing');
  await page.getByRole('button', { name: /^(Start Unit Assessment|Continue Assessment)$/ }).click();
  await expect(visible(page, 'Your answer')).toHaveValue('Unit one explanation');
  await expect(visible(page, 'Edit Code answer')).toHaveText('// unit one code', { useInnerText: true });
  await shot(page, info, 'assessment');
  await page.getByRole('button', { name: 'Back to Unit (answers are preserved)', exact: true }).click();
  const materials = page.getByRole('complementary', { name: 'Unit materials', exact: true });
  await materials.locator('summary').filter({ hasText: /^Assessment history/ }).click();
  await materials.getByRole('button', { name: /Ownership and borrowing.*Historical practice needed.*Attempt 1/ }).click();
  await expect(page.getByText('Some parts still need changes', { exact: true })).toBeVisible();
  await expect(page.getByText('Acceptance record: more evidence needed', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View my answers', exact: true }).click();
  await expect(page.getByText('Historical explanation', { exact: true })).toBeVisible();
  await expect(page.getByText('Historical code', { exact: true })).toBeVisible();
  await page.getByRole('main').locator('li').filter({ hasText: 'Add a borrowing example' }).getByRole('button', { name: 'Ask about this', exact: true }).click();
  await expect(composer(page)).toContainText('Ownership and borrowing · Assessment');
  await expect(composer(page)).toContainText('Add a borrowing example');
  await expectTemporaryComposer(page);
  await shot(page, info, 'record');
  await sessionMenu(page).click();
  await page.getByRole('menuitem', { name: 'New conversation', exact: true }).click();
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await visible(page, 'Ask Agent').fill('Draft of the second conversation');
  await expectTemporaryComposer(page);
  await sessionMenu(page).click();
  await page.getByRole('menuitem', { name: /^Ownership and borrowing/ }).click();
  await expect(visible(page, 'Ask Agent')).toHaveValue('A question about borrowing');
  await expect(composer(page)).toContainText('Add a borrowing example');
  await sessionMenu(page).click();
  await page.getByRole('menuitem', { name: /^New conversation./ }).click();
  await expect(visible(page, 'Ask Agent')).toHaveValue('Draft of the second conversation');
  await page.reload();
  await expect(page.getByText('Acceptance record: more evidence needed', { exact: true })).toBeVisible();
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await sessionMenu(page).click();
  await page.getByRole('menuitem', { name: /^Ownership and borrowing/ }).click();
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await goRoute(page);
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Collapse Agent', exact: true }).click();
  await expect(visible(page, 'Learning path adjustment idea')).toHaveValue('');
  await visible(page, 'Learning path adjustment idea').fill('Independent draft of the roadmap conversation');
  await expectTemporaryComposer(page);
  await page.reload();
  await page.getByRole('button', { name: 'Collapse Agent', exact: true }).click();
  await expect(visible(page, 'Learning path adjustment idea')).toHaveValue('');
  await expect(page.getByText('Acceptance data: two independent units.', { exact: true })).toBeVisible();
  await shot(page, info, 'route');
  await page.reload();
  await expect(page.getByText('Acceptance data: two independent units.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm Learning path changes', exact: true })).toHaveCount(0);
});

test('inline route review keeps learned history, blocks every composer, and applies the whole proposal without generating lessons', async ({ page, context }, info) => {
  const data = seedRouteReview(seed(info).root);
  await page.goto(`/?space=${data.spaceId}&tab=route&unit=${data.learnedIds[1]}`);
  const agent = page.getByRole('complementary', { name: 'Agent', exact: true });
  const decision = agent.getByTestId('route-decision'), preview = page.getByTestId('route-proposal');
  await expect(preview).toHaveAttribute('data-proposal-id', data.proposalId);
  await expect(decision).toHaveAttribute('data-proposal-id', data.proposalId);
  await expect(page.getByLabel('Ask Agent', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Learning path adjustment idea', { exact: true })).toHaveCount(0);
  await expect(preview.getByRole('button', { name: 'Confirm Learning path changes', exact: true })).toHaveCount(0);
  await expect(preview.locator('[data-unit-id][data-change="added"]')).toHaveCount(2);
  const removed = preview.locator(`[data-unit-id="${data.removedId}"]`);
  await expect(removed).toHaveAttribute('data-change', 'removed');
  await expect(removed.locator('del')).toContainText(['Introduction to concurrency', 'A first look at threads.']);
  await expect(removed.getByRole('button')).toHaveCount(0);
  const modified = preview.locator('[data-unit-id][data-change="modified"]');
  await expect(modified.locator('del')).toContainText(['Command-line project', 'Build a small tool.']);
  await expect(modified.locator('ins')).toContainText(['Word counter: input and error handling', 'Read the file step by step, count words and report errors']);
  await expect(modified.getByLabel('Unit goals (before)')).toContainText('Write a command-line program');
  await expect(modified.getByLabel('Unit goals (after)')).toContainText('Handle missing files and empty input');
  for (const id of data.learnedIds) {
    await expect(preview.locator(`[data-unit-id="${id}"]`)).toContainText('Passed');
    await expect(preview.locator(`[data-unit-id="${id}"]`).getByRole('button', { name: 'View existing Lesson' })).toBeEnabled();
  }
  await preview.locator(`[data-unit-id="${data.learnedIds[1]}"]`).getByRole('button', { name: 'View existing Lesson' }).click();
  await expect(page.locator('.lesson-prose')).toContainText('Saved lesson: Ownership and moves.');
  await expect(decision).toBeVisible();
  await expect(agent.getByLabel('Ask Agent', { exact: true })).toHaveCount(0);
  await decision.getByRole('button', { name: 'View changes in the Learning path', exact: true }).click();
  await page.goto(`/?space=${data.spaceId}&tab=requirement&unit=${data.learnedIds[1]}`);
  await expect(page.getByRole('button', { name: 'Modify', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Reply to Agent', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('route-decision')).toBeVisible();
  await page.getByTestId('route-decision').getByRole('button', { name: 'View changes in the Learning path', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `artifacts/route-review-pending-${info.project.name}.png`, animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveClass(/dark/);
  await page.screenshot({ path: `artifacts/route-review-dark-${info.project.name}.png`, animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(decision.getByRole('button', { name: 'Confirm Learning path changes', exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/route-review-narrow-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await modified.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/route-review-detail-${info.project.name}.png`, animations: 'disabled' });
  await decision.getByRole('button', { name: 'Reject', exact: true }).click();
  await decision.getByLabel('Revision feedback (optional)').fill('Split the project into smaller pieces and keep the completed units.');
  await expect(decision).toContainText('The Agent is unavailable. Your rejection and feedback will still be saved');
  await page.screenshot({ path: `artifacts/route-review-rejection-${info.project.name}.png`, animations: 'disabled' });
  await decision.getByRole('button', { name: 'Back to decision', exact: true }).click();
  await agent.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(agent.getByRole('button', { name: 'Switch conversation', exact: true })).toContainText('New conversation');
  await expect(decision).toBeVisible();
  await expect(agent.getByLabel('Ask Agent', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(decision).toBeVisible();
  const otherTab = await context.newPage();
  await otherTab.goto(page.url());
  await expect(otherTab.getByTestId('route-decision')).toBeVisible();
  let release!: () => void, received!: () => void, heldOnce = false;
  let releaseUnit!: () => void, receivedUnit!: () => void, heldUnitOnce = false;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const captured = new Promise<void>((resolve) => { received = resolve; });
  const unitHeld = new Promise<void>((resolve) => { releaseUnit = resolve; });
  const unitCaptured = new Promise<void>((resolve) => { receivedUnit = resolve; });
  await page.route(`**/api/spaces/${data.spaceId}`, async (route) => {
    if (!heldOnce) {
      heldOnce = true; const response = await route.fetch(); received(); await held; await route.fulfill({ response });
    } else await route.continue();
  });
  await page.route(`**/api/spaces/${data.spaceId}/units/${data.removedId}`, async (route) => {
    if (!heldUnitOnce) {
      heldUnitOnce = true; receivedUnit(); await unitHeld; await route.continue();
    } else await route.continue();
  });
  try {
    // Delay both an old workspace snapshot and a second refresh's unit read.
    // Neither may restore review or surface a retired unit's 404 after apply.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await captured;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await unitCaptured;
    await decision.getByRole('button', { name: 'Confirm Learning path changes', exact: true }).click();
    await expect(preview).toHaveCount(0);
    await expect(agent.getByLabel('Ask Agent', { exact: true })).toBeVisible();
    await expect(page.getByRole('main').locator('[data-slot="card"]').filter({ hasText: 'Recommended next step' })).toContainText('Borrowing rules and references');
    const delivered = page.waitForResponse((response) => response.url().endsWith(`/api/spaces/${data.spaceId}`) && response.ok());
    const retiredUnit = page.waitForResponse((response) => response.url().endsWith(`/units/${data.removedId}`) && response.status() === 404);
    release(); releaseUnit(); await Promise.all([delivered, retiredUnit]);
    await page.waitForTimeout(500);
    await expect(preview).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: 'The unit is not in the current learning roadmap' })).toHaveCount(0);
    await expect(page).toHaveURL(new RegExp(`unit=${data.learnedIds[1]}`));
    await page.screenshot({ path: `artifacts/route-review-applied-${info.project.name}.png`, animations: 'disabled' });
  } finally { release(); releaseUnit(); }
  await otherTab.bringToFront();
  await otherTab.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(otherTab.getByTestId('route-decision')).toHaveCount(0);
  await expect(otherTab.locator('[data-slot="card-title"]').filter({ hasText: 'Word counter: input and error handling' })).toBeVisible();
  const state = await page.evaluate(async (space) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token };
    const workspace = await (await fetch(`/api/spaces/${space}`, { headers })).json() as Workspace;
    const units = await Promise.all(workspace.route.content!.stages.flatMap((stage) => stage.units).map(async (unit) =>
      (await fetch(`/api/spaces/${space}/units/${unit.id}`, { headers })).json() as Promise<UnitDetail>));
    return { workspace, units };
  }, data.spaceId);
  expect(state.workspace.route.content).toEqual(data.after);
  expect(state.workspace.tasks).toHaveLength(0);
  const learnedIds = new Set<string>(data.learnedIds);
  expect(state.units.filter((unit) => learnedIds.has(unit.id)).map((unit) => [unit.status, unit.records[0]?.valid, unit.lesson?.revision])).toEqual([['passed', true, 1], ['passed', true, 1]]);
  expect(state.units.filter((unit) => !learnedIds.has(unit.id)).every((unit) => !unit.started && unit.lesson === null)).toBe(true);
  await otherTab.close();
});

test('IDE saves on input, retries failures without losing edits and keeps external content until the learner chooses', async ({ page }, info) => {
  const data = seed(info);
  const path = join(data.root, 'projects', data.spaceId, 'autosave.rs');
  writeFileSync(path, '// initial');
  await page.goto(`/?space=${data.spaceId}&tab=route`);
  await enterUnit(page, 'Ownership and borrowing');
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  const tree = page.getByRole('tree', { name: 'Project file tree', exact: true });
  await tree.getByRole('treeitem', { name: 'autosave.rs', exact: true }).click();
  const editor = visible(page, 'Edit autosave.rs');
  const ide = page.getByRole('region', { name: 'IDE and terminal', exact: true });
  await expect(page.getByRole('button', { name: 'Save file', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Read disk version', exact: true })).toHaveCount(0);
  await expect(editor).toHaveText('// initial', { useInnerText: true });
  await editor.press('ControlOrMeta+a'); await editor.pressSequentially('// saved while focused');
  await expect.poll(() => readFileSync(path, 'utf8')).toBe('// saved while focused');
  await expect(editor).toBeFocused();
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  let outage = true;
  await page.route('**/project/save', (route) => outage ? route.fulfill({ status: 503, json: { error: 'Test write failure' } }) : route.continue());
  writeFileSync(path, 'external edit 42');
  await editor.fill('// local editing survives');
  await expect(page.getByRole('alert').filter({ hasText: 'Autosave failed for autosave.rs' })).toBeVisible();
  await expect(ide.getByRole('status').filter({ hasText: /^Save failed$/ })).toBeVisible();
  await expect(editor).toHaveText('// local editing survives', { useInnerText: true });
  expect(readFileSync(path, 'utf8')).toBe('external edit 42');
  await shot(page, info, 'autosave-error');
  outage = false;
  // The disk text is not what this editor saved, so the retry must not write over it.
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(ide.getByRole('status').filter({ hasText: /^Changed on disk$/ })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Autosave failed for autosave.rs' })).toHaveCount(0);
  expect(readFileSync(path, 'utf8')).toBe('external edit 42');
  await expect(editor).toHaveText('// local editing survives', { useInnerText: true });
  await ide.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  expect(readFileSync(path, 'utf8')).toBe('// local editing survives');
  writeFileSync(path, 'external newer 64');
  await editor.press('End'); await editor.pressSequentially('!');
  await expect(ide.getByRole('status').filter({ hasText: /^Changed on disk$/ })).toBeVisible();
  expect(readFileSync(path, 'utf8')).toBe('external newer 64');
  await ide.getByRole('button', { name: 'Keep mine', exact: true }).click();
  await expect.poll(() => readFileSync(path, 'utf8')).toBe('// local editing survives!');
  await editor.press('Backspace');
  await expect.poll(() => readFileSync(path, 'utf8')).toBe('// local editing survives');
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Disk version comparison', exact: true })).toHaveCount(0);
  await shot(page, info, 'autosave-normal');
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await expect(editor).toHaveText('// local editing survives', { useInnerText: true });
  await shot(page, info, 'autosave-fullscreen');
  // Esc leaves fullscreen for the split IDE.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Fullscreen IDE', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close autosave.rs' }).click();
  await tree.getByRole('treeitem', { name: 'autosave.rs', exact: true }).click();
  await expect(editor).toHaveText('// local editing survives', { useInnerText: true });
  await tree.getByRole('treeitem', { name: 'autosave.rs', exact: true }).press('F2');
  await visible(page, 'Rename').fill('renamed.rs');
  await visible(page, 'Rename').press('Enter');
  await expect(tree.getByRole('treeitem', { name: 'renamed.rs', exact: true })).toHaveAttribute('data-entry-id', 'renamed.rs');
  await expect(page.getByRole('button', { name: 'Close autosave.rs' })).toHaveCount(0);
  await page.reload();
  await tree.getByRole('treeitem', { name: 'renamed.rs', exact: true }).click();
  await expect(visible(page, 'Edit renamed.rs')).toHaveText('// local editing survives', { useInnerText: true });
  await page.getByRole('button', { name: 'Ask about this file', exact: true }).click();
  await expectTemporaryComposer(page);
  await expect(composer(page)).toContainText('renamed.rs');
  await expect(composer(page)).toContainText('local editing survives');
  await shot(page, info, 'ide');
  await page.reload();
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
});

test('autosave preserves reverted text across pending writes, closed tabs, rename and lost responses', async ({ page }, info) => {
  const data = seed(info), root = join(data.root, 'projects', data.spaceId);
  writeFileSync(join(root, 'revert.rs'), '// original 17');
  writeFileSync(join(root, 'parallel.rs'), '// original 29');
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${data.unitIds[0]}`);
  const tree = page.getByRole('tree', { name: 'Project file tree', exact: true });
  await tree.getByRole('treeitem', { name: 'revert.rs', exact: true }).click();
  const editor = visible(page, 'Edit revert.rs');
  const ide = page.getByRole('region', { name: 'IDE and terminal', exact: true });
  let saved = false, release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/project/save', async (route) => {
    const response = await route.fetch();
    if (route.request().postDataJSON().content === '// intermediate 83') { saved = true; await held; }
    await route.fulfill({ response });
  });
  await editor.fill('// intermediate 83');
  await expect.poll(() => saved).toBe(true);
  await editor.fill('// original 17');
  await expect(ide.getByRole('status').filter({ hasText: /^Saving…$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Close revert.rs', exact: true }).click();
  await tree.getByRole('treeitem', { name: 'parallel.rs', exact: true }).click();
  await visible(page, 'Edit parallel.rs').fill('// parallel edit 61');
  await page.getByRole('button', { name: 'Refresh explorer', exact: true }).click();
  await tree.getByRole('treeitem', { name: 'revert.rs', exact: true }).click();
  await expect(editor).toHaveText('// original 17', { useInnerText: true });
  expect(readFileSync(join(root, 'revert.rs'), 'utf8')).toBe('// intermediate 83');
  await tree.getByRole('treeitem', { name: 'revert.rs', exact: true }).press('F2');
  await visible(page, 'Rename').fill('reverted.rs');
  await visible(page, 'Rename').press('Enter');
  await expect(editor).toHaveAttribute('aria-disabled', 'true');
  release();
  await expect(tree.getByRole('treeitem', { name: 'reverted.rs', exact: true })).toBeVisible();
  expect(readFileSync(join(root, 'reverted.rs'), 'utf8')).toBe('// original 17');
  expect(readFileSync(join(root, 'parallel.rs'), 'utf8')).toBe('// parallel edit 61');
  await page.unroute('**/project/save');
  await tree.getByRole('treeitem', { name: 'reverted.rs', exact: true }).click();
  const renamed = visible(page, 'Edit reverted.rs');
  let dropped = false;
  await page.route('**/project/save', async (route) => {
    if (!dropped && route.request().postDataJSON().content === '// response lost 97') { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await renamed.fill('// response lost 97');
  await expect(ide.getByRole('status').filter({ hasText: /^Save failed$/ })).toBeVisible();
  expect(readFileSync(join(root, 'reverted.rs'), 'utf8')).toBe('// response lost 97');
  await renamed.fill('// original 17');
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  expect(readFileSync(join(root, 'reverted.rs'), 'utf8')).toBe('// original 17');
  await page.unroute('**/project/save');
  let uncertain = false, loseResponse!: () => void;
  const lost = new Promise<void>((resolve) => { loseResponse = resolve; });
  await page.route('**/project/save', async (route) => {
    const response = await route.fetch();
    if (route.request().postDataJSON().content === '// uncertain write 43') {
      uncertain = true; await lost; await route.abort();
    } else await route.fulfill({ response });
  });
  await renamed.fill('// uncertain write 43');
  await expect.poll(() => uncertain).toBe(true);
  await renamed.fill('// original 17');
  loseResponse();
  await expect(ide.getByRole('status').filter({ hasText: /^Save failed$/ })).toBeVisible();
  expect(readFileSync(join(root, 'reverted.rs'), 'utf8')).toBe('// uncertain write 43');
  const refreshed = page.waitForResponse((response) => response.url().endsWith('/project/file?path=reverted.rs'));
  await page.getByRole('button', { name: 'Refresh explorer', exact: true }).click();
  await (await refreshed).finished();
  await expect(page.getByRole('button', { name: 'Refresh explorer', exact: true })).toBeEnabled();
  await expect(renamed).toHaveText('// original 17', { useInnerText: true });
  const restart = page.getByRole('button', { name: 'New terminal', exact: true });
  if (await restart.isVisible()) { await restart.click(); await expect(restart).toHaveCount(0); }
  const input = page.getByRole('textbox', { name: 'Local terminal input', exact: true });
  await input.pressSequentially('cat reverted.rs > recovered.txt'); await input.press('Enter');
  await expect.poll(() => { try { return readFileSync(join(root, 'recovered.txt'), 'utf8'); } catch { return ''; } }).toBe('// original 17');
  await expect(ide.getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  expect(readFileSync(join(root, 'reverted.rs'), 'utf8')).toBe('// original 17');
  await page.reload();
  await tree.getByRole('treeitem', { name: 'reverted.rs', exact: true }).click();
  await expect(renamed).toHaveText('// original 17', { useInnerText: true });
});

test('unavailable business API displays a retryable failure without stale spaces', async ({ page }, info) => {
  await page.route('**/api/spaces', (route) => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ code: 'LOCAL_DATA_UNAVAILABLE' }) }));
  await page.goto('/');
  await expect(page.getByRole('alert')).toContainText('Unable to save or read local data');
  await visible(page, 'What would you like to learn?').fill('No space can be created until the service recovers');
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeDisabled();
  await expect(spaceCard(page, 'Storage check Rust')).toHaveCount(0);
  await shot(page, info, 'load-error');
  await page.unroute('**/api/spaces');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Learning spaces', exact: true }).click();
  await expect(spaceCard(page, 'Storage check Rust')).toBeVisible();
});

test('original lesson quotation and bring-to-IDE actions retain real data through retries', async ({ page }, info) => {
  const data = seed(info), unit = data.unitIds[1]!;
  // Present a valid newly generated unit without a session, with a stored code example.
  await page.route(`**/api/spaces/${data.spaceId}`, async (route) => {
    const response = await route.fetch(); const workspace = await response.json() as Workspace;
    await route.fulfill({ json: { ...workspace, sessions: workspace.sessions.filter((s) => s.unitId !== unit) } });
  });
  await page.route(`**/api/spaces/${data.spaceId}/units/${unit}`, async (route) => {
    const response = await route.fetch(); const detail = await response.json() as UnitDetail;
    await route.fulfill({ json: { ...detail, lesson: { title: 'Error handling', content: 'Keep the first lesson quote.\n\n```rust\nfn main() { println!("example"); }\n```' } } });
  });
  let dropped = false;
  await page.route(`**/api/spaces/${data.spaceId}/sessions`, async (route) => {
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${unit}`);
  await expect(visible(page, 'Ask Agent')).toBeDisabled();
  const passage = page.getByText('Keep the first lesson quote.', { exact: true });
  await passage.evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Ask Agent', exact: true }).click();
  await expect(page.getByRole('alert').filter({ has: page.getByRole('button', { name: 'Retry', exact: true }) })).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(composer(page)).toContainText('Keep the first lesson quote.');
  await expectTemporaryComposer(page);
  await page.getByRole('button', { name: 'Open in IDE', exact: true }).click();
  const code = 'fn main() { println!("example"); }';
  await expect(visible(page, 'Edit example.rs')).toHaveText(code, { useInnerText: true });
  await expect.poll(() => readFileSync(join(data.root, 'projects', data.spaceId, 'example.rs'), 'utf8')).toBe(code);
  await page.getByRole('button', { name: 'Open in IDE', exact: true }).click();
  await expect(visible(page, 'Edit example-1.rs')).toHaveText(code, { useInnerText: true });
  expect(readFileSync(join(data.root, 'projects', data.spaceId, 'example.rs'), 'utf8')).toBe(code);
  await expect.poll(() => readFileSync(join(data.root, 'projects', data.spaceId, 'example-1.rs'), 'utf8')).toBe(code);
});

test('stored Markdown sections and assessment prompts render headings, tables and code without rewriting artifacts', async ({ page }, info) => {
  const data = seed(info), unit = data.unitIds[1]!;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const code = 'const name: string = "learner";\nconsole.log(`Hello, ${name}`);';
  const body = 'The compiler configuration keeps **type checking** and `strict`.\n\n| Option | Meaning |\n| --- | --- |\n| target | ES2022 |\n| strict | checks enabled |\n\n### Example code\n\n```ts\n' + code + '\n```\n\n1. Check types\n2. Compile and run';
  const assessment = 'Fix the **toolchain** and keep the file structure.\n\n```text\nreport-tool/\n  src/index.ts\n```\n\n```ts\n' + code + '\n```\n\n| Command | Purpose |\n| --- | --- |\n| tsc | Compile |\n\n1. Enable strict\n2. Explain the output';
  const rawHeading = `## Compiler configuration\r\n\r\n${body.replaceAll('\n', '\r\n')}`;
  await page.route(`**/api/spaces/${data.spaceId}/units/${unit}`, async (route) => {
    const response = await route.fetch(), detail = await response.json() as UnitDetail;
    await route.fulfill({ json: { ...detail, lesson: { title: 'Error handling', content: '', intro: 'Study configuration; do not treat body text as a heading.', blocks: [
      { type: 'h2', id: 'compiler-options', text: rawHeading },
      { type: 'callout', title: 'Check results', text: 'Keep line breaks.\n\n```unknown-language\nline one\n  line two\n```' },
      { type: 'p', text: '### Additional notes\n\nThis body also supports Markdown and $x^2$.' },
      { type: 'code', file: 'flow.mmd', language: 'mermaid', code: 'flowchart LR\n  Source[Read legacy lesson] --> Render[Render diagram]', caption: 'The original diagram note is kept.' },
      { type: 'markdown', text: '```mermaid\nflowchart LR\n  Input[Legacy body] --> Output[Show result]\n```' },
      { type: 'h2', id: 'review', text: 'Review' },
    ] }, assessment: { ...detail.assessment, q1: 'Explain `tsc`.\n\n- Compile\n- Run', q2: assessment, starter: '' } } });
  });
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${unit}`);
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const article = page.locator('.lesson-prose'), heading = article.locator('#compiler-options');
  await expect(heading).toHaveText('Compiler configuration');
  await expect(article.getByRole('heading', { name: 'Example code', exact: true })).toBeVisible();
  await expect(article.getByRole('heading', { name: 'Additional notes', exact: true })).toHaveCount(1);
  await expect(article.locator('table tbody tr')).toHaveCount(2);
  await expect(article.locator('table')).toContainText('ES2022');
  await expect.poll(() => article.locator('pre').first().evaluate((el) => new Set([el, ...el.querySelectorAll('*')].map((node) => getComputedStyle(node).color)).size)).toBeGreaterThan(2);
  expect(await article.locator('pre').first().textContent()).toBe(code);
  await expect(article.locator('pre').nth(1)).toHaveText('line one\n  line two');
  await expect.poll(() => article.locator('pre').nth(1).evaluate((el) => new Set([el, ...el.querySelectorAll('*')].map((node) => getComputedStyle(node).color)).size)).toBe(1);
  await expect(article.locator('ol > li')).toHaveText(['Check types', 'Compile and run']);
  await expect(article.locator('.katex annotation')).toHaveText('x^2');
  const diagrams = article.locator('[data-streamdown="mermaid-block"]');
  await diagrams.first().scrollIntoViewIfNeeded();
  await expect(diagrams.first().locator('svg')).toContainText('Read legacy lesson');
  await diagrams.first().locator('..').screenshot({ path: `artifacts/lesson-math-diagram-legacy-${info.project.name}.png`, animations: 'disabled' });
  await diagrams.nth(1).scrollIntoViewIfNeeded();
  await expect(diagrams.nth(1).locator('svg')).toContainText('Show result');
  await expect(article).toContainText('The original diagram note is kept.');
  await expect(article.getByRole('button', { name: 'Open in IDE', exact: true })).toHaveCount(2);
  const toc = page.getByRole('complementary', { name: 'Unit materials' });
  await expect(toc.getByRole('link')).toHaveText(['Compiler configuration', 'Review']);
  await toc.getByRole('link', { name: 'Review', exact: true }).click();
  await expect.poll(() => article.locator('..').evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  await toc.getByRole('link', { name: 'Compiler configuration', exact: true }).click();
  await expect(heading).toBeInViewport();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.screenshot({ path: `artifacts/markdown-lesson-light-${info.project.name}.png`, animations: 'disabled' });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: `artifacts/markdown-lesson-dark-${info.project.name}.png`, animations: 'disabled' });
  // Render-only compatibility must not modify the source heading or lose code when copied into the IDE.
  expect((await page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await fetch(`/api/spaces/${space}/units/${unit}`, { headers: { 'X-RMHTC-Token': token } })).json();
  }, { space: data.spaceId, unit })).lesson.blocks[0].text).toBe(rawHeading);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await article.getByRole('button', { name: 'Copy', exact: true }).first().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await article.getByRole('button', { name: 'Open in IDE', exact: true }).first().click();
  await expect(visible(page, 'Edit example.ts')).toHaveText(code, { useInnerText: true });
  await page.goto(`/?space=${data.spaceId}&tab=assessment&unit=${unit}`);
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const questions = page.locator('[data-slot="card-description"]');
  await expect(questions.first().locator('ul > li')).toHaveText(['Compile', 'Run']);
  const question = questions.nth(1);
  await expect(question.locator('pre')).toHaveCount(2);
  expect(await question.locator('pre').nth(1).textContent()).toBe(`${code}\n`);
  await expect(question.locator('table')).toContainText('Compile');
  await expect(question.locator('ol > li')).toHaveText(['Enable strict', 'Explain the output']);
  await expect(page.locator('p pre, h2 pre, h2 table')).toHaveCount(0);
  // The existing application shell has a 1100px minimum width.
  await page.setViewportSize({ width: 1100, height: 1000 });
  await question.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await expect(question.locator('ol > li').last()).toBeInViewport();
  await page.screenshot({ path: `artifacts/markdown-assessment-dark-${info.project.name}.png`, animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('Markdown lessons derive directories and offer code, callouts and optional practice without sending answers', async ({ page }, info) => {
  const data = seed(info), unit = data.unitIds[1]!;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const code = 'fn main() {\n    let s1 = String::from("hello");\n    let s2 = s1;\n\n    println!("{s2}");\n    // ## This is only a code comment\n}';
  const question = 'What happens if the last line is changed to `println!("{s1}")`?';
  const content = [
    'Understand ownership through an editable example. Predict the result first, then verify it by hand.',
    '## Understand **ownership**\n\nAssignment may move ownership instead of copying data.',
    `\`\`\`rust file="move demo.rs"\n${code}\n\`\`\``,
    '> [!TIP]\n> First compare assigning an integer with assigning a `String`, then explain why they differ.',
    '> [!WARNING]\n> The example was not run automatically; after you bring it into the IDE it autosaves and you decide what to edit and run.',
    '## Understand **ownership**\n\nUse the exercise below to check your understanding.',
    `::::practice\n${question}\n\n:::hint\n## Hint inner heading\n\nHint content: think about which assignment moved ownership.\n:::\n\n:::solution\n## Explanation inner heading\n\nReference conclusion: the compiler rejects using \`s1\` after its ownership has moved.\n:::\n::::`,
    '::::practice\nChange the greeting to your own name, then observe the output.\n::::',
  ].join('\n\n');
  await page.route(`**/api/spaces/${data.spaceId}/units/${unit}`, async (route) => {
    const response = await route.fetch(), detail = await response.json() as UnitDetail;
    await route.fulfill({ json: { ...detail, lesson: { title: 'Ownership practice', content, revision: detail.lesson?.revision ?? 0 } } });
  });
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${unit}`);
  const article = page.locator('.lesson-prose');
  const toc = page.getByRole('complementary', { name: 'Unit materials' });
  await expect(toc.getByRole('link')).toHaveText(['Understand ownership', 'Understand ownership']);
  const anchors = await toc.getByRole('link').evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(new Set(anchors).size).toBe(2);
  await toc.getByRole('link').nth(1).click();
  await expect(article.locator(anchors[1]!)).toBeInViewport();
  await toc.getByRole('link').first().click();
  await expect(article.locator(anchors[0]!)).toBeInViewport();
  await expect(article.getByText('move demo.rs', { exact: true })).toBeVisible();
  await expect.poll(() => article.locator('pre').first().textContent()).toBe(code);
  await expect(article.locator('pre span').first()).toBeVisible();
  await expect(article.getByRole('alert').filter({ hasText: 'Tip' })).toContainText('First compare assigning an integer');
  await expect(article.getByRole('alert').filter({ hasText: 'Warning' })).toContainText('The example was not run automatically');
  const practice = article.getByRole('region', { name: 'Try it yourself', exact: true }).first();
  await expect(article.getByRole('region', { name: 'Try it yourself', exact: true })).toHaveCount(2);
  await expect(practice.locator('details[open]')).toHaveCount(0);
  await expect(practice.getByText(/Hint content:/)).toBeHidden();
  await expect(practice.getByText(/Reference conclusion:/)).toBeHidden();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await article.locator('..').evaluate((el) => { el.scrollTop = 0; });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.screenshot({ path: `artifacts/lesson-enhanced-default-${info.project.name}.png`, animations: 'disabled' });
  await practice.locator('summary').filter({ hasText: 'View hint' }).click();
  await expect(practice.getByText(/Hint content:/)).toBeVisible();
  await expect(practice.getByText(/Reference conclusion:/)).toBeHidden();
  await practice.locator('summary').filter({ hasText: 'Reference explanation' }).click();
  await expect(practice.getByText(/Reference conclusion:/)).toBeVisible();
  await practice.screenshot({ path: `artifacts/lesson-enhanced-expanded-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const input = composer(page).getByRole('textbox');
  await input.fill('I want to try it myself first; do not give the answer directly.');
  let sends = 0;
  page.on('request', (request) => { if (request.method() === 'POST' && /\/sessions\/[^/]+\/messages$/.test(request.url())) sends++; });
  await practice.getByRole('button', { name: 'Ask about this', exact: true }).click();
  await expect(input).toHaveValue('I want to try it myself first; do not give the answer directly.');
  await expect(composer(page)).toContainText(question);
  await expect(composer(page)).not.toContainText('Hint content:');
  await expect(composer(page)).not.toContainText('Reference conclusion:');
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await article.getByRole('button', { name: 'Copy', exact: true }).first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await article.getByRole('button', { name: 'Open in IDE', exact: true }).first().click();
  await expect(visible(page, 'Edit move demo.rs')).toHaveText(code, { useInnerText: true });
  await expect.poll(() => readFileSync(join(data.root, 'projects', data.spaceId, 'move demo.rs'), 'utf8')).toBe(code);
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await page.getByRole('button', { name: 'View Lesson', exact: true }).click();
  const drawer = page.getByRole('dialog'), drawerPractice = drawer.getByRole('region', { name: 'Try it yourself', exact: true }).first();
  await expect(drawerPractice.locator('details[open]')).toHaveCount(0);
  await drawerPractice.locator('summary').filter({ hasText: 'View hint' }).click();
  await drawerPractice.locator('summary').filter({ hasText: 'Reference explanation' }).click();
  await drawerPractice.evaluate((el) => el.scrollIntoView({ block: 'end' }));
  await page.screenshot({ path: `artifacts/lesson-enhanced-drawer-${info.project.name}.png`, animations: 'disabled' });
  const ids = await page.locator('.lesson-prose h2[id]').evaluateAll((headings) => headings.map((h) => h.id));
  expect(new Set(ids).size).toBe(ids.length);
  await drawerPractice.getByRole('button', { name: 'Ask about this', exact: true }).click();
  await expect(drawer).toHaveCount(0);
  await expect(input).toHaveValue('I want to try it myself first; do not give the answer directly.');
  await expect(composer(page)).toContainText(question);
  await expect(composer(page)).not.toContainText('Reference conclusion:');
  expect(sends).toBe(0);
  expect(errors).toEqual([]);
});

test('lesson formulas and Mermaid diagrams render in the reader, folded answers and IDE drawer without changing code', async ({ page }, info) => {
  const data = seed(info), unit = data.unitIds[1]!;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const file = `formula-${randomUUID()}.ts`;
  const code = 'const formula = "$x^2$";\nconst price = "$5";';
  const content = [
    '## Formulas and flow',
    'Inline formula $E=mc^2$ reads with the body text. The escaped amount \\$5 stays literal and `$not_math$` stays code.',
    '$$\n\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}\n$$',
    '```mermaid\nflowchart LR\n  Read[Read input] --> Validate{Check boundaries}\n  Validate -->|valid| Explain[Explain result]\n  Validate -->|invalid| Retry[Re-enter]\n```',
    '::::practice\nDerive the result of $x_1+x_2$, then expand the explanation.\n\n:::solution\nFirst compute $\\frac{1}{2}$, then observe the call process.\n\n```mermaid\nsequenceDiagram\n  Learner->>Program: submit input\n  Program-->>Learner: Return result\n```\n:::\n::::',
    `\`\`\`typescript file=${file}\n${code}\n\`\`\``,
  ].join('\n\n');
  await page.route(`**/api/spaces/${data.spaceId}/units/${unit}`, async (route) => {
    const response = await route.fetch(), detail = await response.json() as UnitDetail;
    await route.fulfill({ json: { ...detail, lesson: { title: 'Formulas and flowchart', content } } });
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${unit}`);
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const article = page.locator('.lesson-prose');
  const diagram = article.locator('[data-streamdown="mermaid"] svg').first();
  await expect(diagram).toBeVisible();
  await expect(diagram).toContainText('Check boundaries');
  await page.screenshot({ path: `artifacts/lesson-math-diagram-light-${info.project.name}.png`, animations: 'disabled' });
  await article.locator('[data-streamdown="mermaid-block"]').first().screenshot({ path: `artifacts/lesson-mermaid-light-${info.project.name}.png`, animations: 'disabled' });
  await expect(article.locator('.katex')).toHaveCount(4);
  await expect(article.locator('.katex-display')).toHaveCount(1);
  await expect(article.locator('.katex annotation').first()).toHaveText('E=mc^2');
  await expect(article).toContainText('The escaped amount $5 stays literal');
  await expect(article.locator('code').filter({ hasText: '$not_math$' })).toHaveCount(1);
  const solution = article.locator('details').filter({ hasText: 'First compute' });
  await expect(solution.locator('.katex')).toBeHidden();
  await solution.locator('summary').click();
  await expect(solution.locator('.katex')).toBeVisible();
  await expect(solution.locator('svg')).toBeVisible();
  await expect(solution.locator('svg')).toContainText('Return result');
  await expect(article.locator('pre')).toHaveText(code);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await article.getByRole('button', { name: 'Copy', exact: true }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(code);
  await article.locator('..').evaluate((element) => { element.scrollTop = 0; });
  const edge = diagram.locator('path.flowchart-link').first();
  const lightStroke = await edge.evaluate((element) => getComputedStyle(element).stroke);
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await expect.poll(() => edge.evaluate((element) => getComputedStyle(element).stroke)).not.toBe(lightStroke);
  await page.getByRole('button', { name: 'Switch to light theme', exact: true }).click();
  await expect.poll(() => edge.evaluate((element) => getComputedStyle(element).stroke)).toBe(lightStroke);
  await page.getByRole('button', { name: 'Switch to dark theme', exact: true }).click();
  await expect.poll(() => edge.evaluate((element) => getComputedStyle(element).stroke)).not.toBe(lightStroke);
  await expect(solution).toHaveAttribute('open', '');
  expect(await solution.getByText('Learner', { exact: true }).first().evaluate((element) => getComputedStyle(element).fill))
    .toBe(await page.locator('body').evaluate((element) => getComputedStyle(element).color));
  await solution.locator('summary').click();
  await page.screenshot({ path: `artifacts/lesson-math-diagram-dark-${info.project.name}.png`, animations: 'disabled' });
  await article.locator('[data-streamdown="mermaid-block"]').first().screenshot({ path: `artifacts/lesson-mermaid-dark-${info.project.name}.png`, animations: 'disabled' });
  await article.getByRole('button', { name: 'Open in IDE', exact: true }).click();
  await expect(visible(page, `Edit ${file}`)).toHaveText(code, { useInnerText: true });
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  await page.getByRole('button', { name: 'View Lesson', exact: true }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.locator('.katex')).toHaveCount(4);
  await expect(drawer.locator('[data-streamdown="mermaid"] svg').first()).toBeVisible();
  await drawer.locator('summary').filter({ hasText: 'Reference explanation' }).click();
  await expect(drawer.locator('details svg')).toBeVisible();
  await drawer.locator('details').screenshot({ path: `artifacts/lesson-math-diagram-answer-${info.project.name}.png`, animations: 'disabled' });
  await drawer.locator('.lesson-prose').locator('..').evaluate((element) => { element.scrollTop = 0; });
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.screenshot({ path: `artifacts/lesson-math-diagram-drawer-${info.project.name}.png`, animations: 'disabled' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});

test('unknown or incomplete lesson markers retain content and cannot bypass Markdown sanitization', async ({ page }, info) => {
  const data = seed(info), unit = data.unitIds[1]!;
  const content = [
    '## Plain body\n\n| Item | Content |\n| --- | --- |\n| Keep formatting | Table |',
    '```unknown-language\n  keep indentation\n\nlast line\n```',
    ':::unknown\n## Still readable\n\nThe **body** inside an unknown enhancement must be preserved.\n:::',
    'Inline :unknown[extra content] does not disappear either.',
    '<script>window.__lessonInjected = true</script>\n<img src="#" onerror="window.__lessonInjected = true">\n\n[dangerous link](javascript:alert(1))',
    '::::practice{#forged-id onclick="window.__lessonInjected=true"}\nAn exercise works without a hint or an answer.\n::::',
    '::::practice\nA question inside an unclosed exercise.\n\n:::hint\nA hint missing its closing marker must still be readable.',
  ].join('\n\n');
  await page.route(`**/api/spaces/${data.spaceId}/units/${unit}`, async (route) => {
    const response = await route.fetch(), detail = await response.json() as UnitDetail;
    await route.fulfill({ json: { ...detail, lesson: { title: 'Lenient parsing', content } } });
  });
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto(`/?space=${data.spaceId}&tab=unit&unit=${unit}`);
  const article = page.locator('.lesson-prose');
  await expect(article.locator('table')).toContainText('Keep formatting');
  await expect.poll(() => article.locator('pre').textContent()).toBe('  keep indentation\n\nlast line');
  await expect(article.getByText('example.txt', { exact: true })).toBeVisible();
  await expect(article).toContainText('The body inside an unknown enhancement must be preserved.');
  await expect(article).toContainText('extra content');
  await expect(article).toContainText('A question inside an unclosed exercise.');
  await expect(article).toContainText('A hint missing its closing marker must still be readable.');
  await expect(article.locator('details')).toHaveCount(0);
  await expect(article.getByRole('region', { name: 'Try it yourself', exact: true })).toHaveCount(1);
  await expect(article.locator('#forged-id, [onclick], [onerror], script')).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & { __lessonInjected?: boolean }).__lessonInjected)).toBeUndefined();
  await expect(article).toContainText('dangerous link');
  await expect(article.locator('a[href^="javascript:" i]')).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Unit materials' }).getByRole('link')).toHaveText(['Plain body', 'Still readable']);
  await page.screenshot({ path: `artifacts/lesson-enhanced-fallback-${info.project.name}.png`, animations: 'disabled' });
});

test('a late requirement save does not close or discard a newer edit', async ({ page }, info) => {
  await page.goto('/');
  await visible(page, 'What would you like to learn?').fill(`requirement draft race ${info.project.name}`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await visible(page, 'Question 1').fill('What do you want to learn?');
  await visible(page, 'Answer 1').fill('Learning requirement versioning');
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await visible(page, 'Question 2').fill('Current content?');
  await visible(page, 'Answer 2').fill('Old content that was submitted');
  let release!: () => void;
  let received!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const responseReceived = new Promise<void>((resolve) => { received = resolve; });
  await page.route('**/api/spaces/*/requirement', async (route) => {
    const response = await route.fetch(); received(); await held; await route.fulfill({ response });
  });
  try {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await responseReceived;
    await visible(page, 'Answer 2').fill('New content before the response returned');
    release();
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
    await expect(visible(page, 'Answer 2')).toHaveValue('New content before the response returned');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('cell', { name: 'New content before the response returned', exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('cell', { name: 'New content before the response returned', exact: true })).toBeVisible();
  } finally { release(); }
});

test('composer edits never save drafts or restore legacy draft bodies; sending still uses the saved revision', async ({ page, request }, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { token } = await (await request.get('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
  const headers = { 'X-RMHTC-Token': token };
  const created = await request.post('/api/spaces', { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { name: 'temporary input check', goal: 'Verify the difference between temporary input and a sent message' } });
  expect(created.ok()).toBe(true);
  const space = await created.json() as Workspace;
  const session = space.sessions.find((s) => s.scope === 'route')!;
  const path = `/api/spaces/${space.id}/sessions/${session.id}`;
  const legacy = { text: 'Input saved by the legacy version', quote: { source: 'code', label: 'Legacy quote', text: 'legacy source' }, routeSuggestion: 'Legacy roadmap draft' };
  const stored = await request.post(`${path}/draft`, { headers: { ...headers, 'Idempotency-Key': randomUUID() }, data: { ...legacy, revision: 0 } });
  expect(stored.ok()).toBe(true);
  const draftWrites: string[] = [];
  page.on('request', (req) => { if (req.method() === 'POST' && /\/sessions\/[^/]+\/draft$/.test(req.url())) draftWrites.push(req.url()); });
  await page.goto(`/?space=${space.id}&tab=route`);
  await expectTemporaryComposer(page);
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await expect(composer(page).getByRole('button', { name: 'Remove quote' })).toHaveCount(0);
  await visible(page, 'Ask Agent').fill('Another question that has not been sent');
  expect(await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })))).toBe(true);
  await page.getByRole('button', { name: 'Collapse Agent', exact: true }).click();
  await expect(visible(page, 'Learning path adjustment idea')).toHaveValue('');
  await visible(page, 'Learning path adjustment idea').fill('I want to start with a project');
  const unchanged = await (await request.get(path, { headers })).json() as SessionDetail;
  expect(unchanged.draft).toEqual({ ...legacy, revision: 1 });
  await shot(page, info, 'temporary-route-input');
  await page.getByRole('button', { name: 'Save Learning path adjustment idea', exact: true }).click();
  await expect(page.getByText('I want to start with a project', { exact: true })).toHaveCount(1);
  await expect(visible(page, 'Ask Agent')).toHaveValue('Another question that has not been sent');
  await page.reload();
  await expect(page.getByText('I want to start with a project', { exact: true })).toHaveCount(1);
  await expect(visible(page, 'Ask Agent')).toHaveValue('');
  await page.getByRole('button', { name: 'Collapse Agent', exact: true }).click();
  await expect(visible(page, 'Learning path adjustment idea')).toHaveValue('');
  expect(draftWrites).toEqual([]);
  const saved = await (await request.get(path, { headers })).json() as SessionDetail;
  expect(saved.messages.map((m) => ({ text: m.text, quote: m.quote }))).toEqual([{ text: 'I want to start with a project', quote: null }]);
});

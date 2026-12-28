import { readFileSync } from 'node:fs';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import type { SessionDetail, Workspace } from '../../packages/contracts/src/workspace';
import type { ResearchDossier } from '../../packages/contracts/src/intake';

test.use({ viewport: { width: 1440, height: 1000 }, colorScheme: 'light', contextOptions: { reducedMotion: 'reduce' } });
const confirm = (page: Page) => page.getByRole('button', { name: 'Confirm & plan', exact: true });
const composer = (page: Page) => page.getByLabel('Reply to Agent', { exact: true });
const customAnswer = (page: Page) => page.getByLabel('Enter a custom answer', { exact: true });
const shot = async (page: Page, info: TestInfo, state: string) => {
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `artifacts/adaptive-${state}-${info.project.name}.png`, animations: 'disabled' });
};
async function business<T>(page: Page, path: string, body?: unknown): Promise<{ status: number; value: T }> {
  return page.evaluate(async ({ path, body }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const response = await fetch(`/api${path}`, { method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-RMHTC-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() }) },
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, value: await response.json() };
  }, { path, body });
}
async function open(page: Page, name: string) {
  await page.goto('/');
  await page.getByLabel('What would you like to learn?', { exact: true }).fill(`adaptive intake check ${name}`);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByText('Questions to confirm', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const id = new URL(page.url()).searchParams.get('space')!;
  const saved = (await business<Workspace>(page, `/spaces/${id}`)).value;
  const session = saved.sessions.find((s) => s.scope === 'intake')!.id;
  return { id, session, saved };
}
async function researched(page: Page, name: string) {
  const opened = await open(page, name);
  await page.getByRole('radio', { name: /Offline command-line tool/ }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('checkbox', { name: /Spot bad input/ }).check();
  await page.getByRole('button', { name: 'Submit all answers', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  const saved = (await business<Workspace>(page, `/spaces/${opened.id}`)).value;
  const ref = saved.requirement.intake!.researchRef!;
  const dossier = (await business<ResearchDossier>(page, `/spaces/${opened.id}/research/${ref.id}/${ref.revision}`)).value;
  return { ...opened, saved, ref, dossier };
}

test('tool errors before or after a valid draft do not fail intake and remain visible after reload', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  for (const order of ['fetch-first-failure', 'fetch-last-failure']) {
    await page.goto('/');
    await page.getByLabel('What would you like to learn?', { exact: true }).fill(`tool error check ${order} ${info.project.name}`);
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page.getByText('The follow-up fetch did not finish; the requirement draft is organized, please review it.', { exact: true })).toBeVisible();
    const id = new URL(page.url()).searchParams.get('space')!;
    await expect.poll(async () => (await business<Workspace>(page, `/spaces/${id}`)).value.runs[0]?.state).toBe('succeeded');
    const saved = (await business<Workspace>(page, `/spaces/${id}`)).value;
    expect(saved.requirement.value.rows).toEqual([{ question: 'What do you want to learn?', answer: 'Understand file reading and error handling' }]);
    expect(saved.requirement.revision).toBe(1); expect(saved.requirement.confirmed).toBe(false);
    await page.reload();
    await expect(page.getByText('The follow-up fetch did not finish; the requirement draft is organized, please review it.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    const group = page.getByTestId('tool-call-group');
    await expect(group).toContainText('2 calls');
    await expect(group).toContainText('1 succeeded');
    await expect(group.getByTestId('tool-call-issues')).toContainText('1 failed');
    await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
    const failed = group.getByTestId('tool-call').filter({ hasText: 'web_fetch' });
    await failed.getByRole('button').click();
    await expect(failed.locator('pre')).toContainText('http://127.0.0.1/private');
    const session = saved.sessions.find((s) => s.scope === 'intake')!.id;
    const detail = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value;
    expect(detail.messages.at(-1)?.status).toBe('done');
    expect(detail.messages.at(-1)?.parts?.filter((part) => part.type === 'tool').map((part) => part.status))
      .toEqual(order === 'fetch-first-failure' ? ['error', 'done'] : ['done', 'error']);
    await shot(page, info, order === 'fetch-first-failure' ? 'tool-error-before' : 'tool-error-after');
  }
  expect(errors).toEqual([]);
});

test('options/custom answers survive a lost receipt, preserve the composer, and hand a pinned dossier to planning', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { id, session } = await open(page, `answer retry ${info.project.name}`);
  await expect(confirm(page)).toBeDisabled();
  await expect(page.getByText('Answer the pending questions, or revise the requirements and review them again.', { exact: true })).toBeVisible();
  const submit = page.getByRole('button', { name: 'Submit all answers', exact: true });
  const navigation = page.getByRole('navigation', { name: 'Question navigation', exact: true });
  const previous = navigation.getByRole('button', { name: 'Previous', exact: true });
  const next = navigation.getByRole('button', { name: 'Next', exact: true });
  await expect(page.locator('fieldset')).toHaveCount(1);
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(navigation.getByRole('status')).toContainText('Question 1 / 2');
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect(submit).toBeDisabled();
  await shot(page, info, 'questions');
  await page.getByRole('radio', { name: /Offline command-line tool/ }).focus();
  await page.keyboard.press('Space');
  await expect(submit).toBeDisabled(); // Completing only the visible question is not enough.
  await next.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('fieldset')).toHaveCount(1);
  await expect(page.getByRole('radio')).toHaveCount(0);
  await expect(navigation.getByRole('status')).toContainText('Question 2 / 2');
  await expect(next).toBeDisabled();
  await page.getByRole('checkbox', { name: /Spot bad input/ }).check();
  await page.getByRole('checkbox', { name: /Explain state/ }).check();
  await page.getByRole('checkbox', { name: /Other/ }).check();
  await expect(submit).toBeDisabled();
  await customAnswer(page).fill('Compare accented, plain and corrupted records <keep & original>');
  const labelGap = await customAnswer(page).evaluate((input) => {
    const label = input.parentElement!.querySelector('label')!;
    return input.getBoundingClientRect().top - label.getBoundingClientRect().bottom;
  });
  expect(labelGap).toBeGreaterThanOrEqual(8);
  await expect(submit).toBeEnabled();
  await previous.click();
  await expect(page.getByRole('radio', { name: /Offline command-line tool/ })).toBeChecked();
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await expect(submit).toBeEnabled();
  await next.click();
  await expect(page.getByRole('checkbox', { name: /Spot bad input/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Explain state/ })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: /Measure memory/ })).not.toBeChecked();
  await expect(customAnswer(page)).toHaveValue('Compare accented, plain and corrupted records <keep & original>');
  await shot(page, info, 'custom');
  await page.setViewportSize({ width: 390, height: 844 });
  await confirm(page).scrollIntoViewIfNeeded();
  await expect(confirm(page)).toBeInViewport();
  await previous.click();
  const firstOption = page.getByRole('radio', { name: /Offline command-line tool/ });
  await firstOption.scrollIntoViewIfNeeded();
  await expect(firstOption).toBeInViewport();
  await expect(firstOption).toBeChecked();
  await next.click();
  await customAnswer(page).scrollIntoViewIfNeeded();
  await expect(customAnswer(page)).toBeInViewport();
  expect(await previous.evaluate((button) => button.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  await expect(customAnswer(page)).toHaveValue('Compare accented, plain and corrupted records <keep & original>');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, info, 'narrow');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await composer(page).fill('An unsent thought that is not an option answer');
  let dropped = false;
  await page.route('**/questions/*/answer', async (route) => {
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Answer submission was not confirmed' })).toBeVisible();
  await expect(customAnswer(page)).toHaveValue('Compare accented, plain and corrupted records <keep & original>');
  await composer(page).fill('A thought written after the disconnect must be preserved');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  await expect(composer(page)).toHaveValue('A thought written after the disconnect must be preserved');
  const saved = (await business<Workspace>(page, `/spaces/${id}`)).value;
  expect(saved.runs).toHaveLength(2); expect(saved.requirement.confirmed).toBe(false);
  const detail = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value;
  expect(detail.messages.filter((m) => m.role === 'user')).toHaveLength(2);
  const round = detail.questions![0]!;
  expect(round.state).toBe('answered');
  expect(round.answers).toEqual([
    { questionId: round.questions[0]!.id, optionIds: [round.questions[0]!.options[0]!.id], customText: '' },
    { questionId: round.questions[1]!.id, optionIds: [round.questions[1]!.options[0]!.id, round.questions[1]!.options[2]!.id], customText: 'Compare accented, plain and corrupted records <keep & original>' },
  ]);
  await page.locator('summary').filter({ hasText: 'Clarifying questions · Answered' }).click();
  await expect(page.getByText('Other (custom): Compare accented, plain and corrupted records <keep & original>', { exact: true })).toBeVisible();
  const history = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Clarifying questions · Answered' }) });
  await history.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(history.getByText('Selected: Offline command-line tool', { exact: true })).toBeVisible();
  await expect(history.getByText('Other (custom): Compare accented, plain and corrupted records <keep & original>', { exact: true })).toHaveCount(0);
  await history.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(history.getByText('Selected: Offline command-line tool', { exact: true })).toHaveCount(0);
  await expect(history.getByText('Other (custom): Compare accented, plain and corrupted records <keep & original>', { exact: true })).toBeVisible();
  const layout = await history.evaluate((card) => {
    const conversation = card.closest('[role="log"]')!.getBoundingClientRect();
    const question = card.getBoundingClientRect();
    const composer = document.getElementById('ob-input')!.closest('form')!.getBoundingClientRect();
    return { questionWidth: question.width, scrollSpacing: conversation.right - question.right,
      composerSpacing: composer.top - conversation.bottom };
  });
  expect(layout.questionWidth).toBeGreaterThanOrEqual(700);
  expect(layout.scrollSpacing).toBeGreaterThanOrEqual(24);
  expect(layout.composerSpacing).toBeGreaterThanOrEqual(16);
  await shot(page, info, 'answered');
  const ref = saved.requirement.intake!.researchRef!;
  expect(ref.revision).toBe(1);
  await page.getByRole('button', { name: 'View fixed-version research', exact: true }).click();
  const research = page.getByRole('region', { name: 'Fixed-version research', exact: true });
  await expect(research.getByRole('heading', { name: 'Cedar (acceptance fixture project) 4.7.2', exact: true })).toBeVisible();
  await expect(research.getByRole('table')).toContainText('Node 24');
  await expect(research.locator('pre')).toHaveText('  parse("a");\n');
  await expect(research.getByRole('link')).toHaveAttribute('href', 'https://docs.example.org/cedar/4.7.2');
  await expect(research).not.toContainText(ref.id);
  await research.screenshot({ path: `artifacts/adaptive-research-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 844 });
  await research.getByRole('heading', { name: 'Learning scope', exact: true }).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(research.getByRole('link')).toHaveAttribute('rel', 'noopener noreferrer');
  await research.getByRole('link').scrollIntoViewIfNeeded();
  await expect(research.getByRole('link')).toBeInViewport();
  // Keep the tested narrow width; a taller capture includes the whole document
  // without clipping it at the requirement panel's scroll-container boundary.
  await page.setViewportSize({ width: 390, height: 1000 });
  await research.screenshot({ path: `artifacts/adaptive-research-narrow-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export Markdown', exact: true }).click();
  const file = await download, filePath = `artifacts/adaptive-dossier-${info.project.name}.md`;
  expect(file.suggestedFilename()).toBe(`research-${ref.id}-v1.md`);
  await file.saveAs(filePath);
  const markdown = readFileSync(filePath, 'utf8');
  expect(markdown).toContain('# Cedar (acceptance fixture project) 4.7.2');
  expect(markdown).toContain('Cedar parses records block by block'); expect(markdown).not.toContain('FULL-PAGE-ONLY');
  expect(markdown).toContain('```ts\n  parse("a");\n```');
  expect(markdown).toContain('[Official documentation](https://docs.example.org/cedar/4.7.2)');
  const dossier = (await business<ResearchDossier>(page, `/spaces/${id}/research/${ref.id}/${ref.revision}`)).value;
  expect(dossier.content).toBe(markdown);
  expect(dossier).not.toHaveProperty('facts'); expect(dossier).not.toHaveProperty('sources');
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('Change only the schedule: Wednesdays, 45 minutes');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  expect((await business<Workspace>(page, `/spaces/${id}`)).value.requirement.intake!.researchRef).toEqual(ref);
  await confirm(page).click();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  expect((await business<Workspace>(page, `/spaces/${id}`)).value.route.intake!.researchRef).toEqual(ref);
  expect(errors).toEqual([]);
});

test('research Markdown renders without executing HTML, loading images or enabling unsafe source links', async ({ page }, info) => {
  const requests: string[] = [];
  await page.route('https://research-tracker.example/**', async (route) => { requests.push(route.request().url()); await route.abort(); });
  await open(page, `untrusted Markdown check ${info.project.name}`);
  await page.getByRole('radio', { name: /Offline command-line tool/ }).check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('checkbox', { name: /Spot bad input/ }).check();
  await page.getByRole('button', { name: 'Submit all answers', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  await page.getByRole('button', { name: 'View fixed-version research', exact: true }).click();
  const research = page.getByRole('region', { name: 'Fixed-version research', exact: true });
  await expect(research.getByRole('heading', { name: 'Cedar (acceptance fixture project) 4.7.2', exact: true })).toBeVisible();
  await expect(research.locator('script, img, iframe')).toHaveCount(0);
  await expect(research.getByRole('link')).toHaveCount(1);
  await expect(research.getByRole('link')).toHaveAttribute('href', 'https://docs.example.org/cedar/4.7.2');
  await page.getByRole('button', { name: 'Fullscreen preview', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Research preview', exact: true });
  await expect(modal.getByRole('heading', { name: 'Cedar (acceptance fixture project) 4.7.2', exact: true })).toBeVisible();
  await expect(modal.locator('script, img, iframe')).toHaveCount(0);
  await expect(modal.getByRole('link')).toHaveCount(1);
  await expect(modal.getByRole('link')).toHaveAttribute('href', 'https://docs.example.org/cedar/4.7.2');
  await modal.getByRole('tab', { name: 'Markdown source', exact: true }).click();
  await expect(modal.getByLabel('Markdown source content', { exact: true })).toContainText('window.__researchInjected');
  await modal.getByRole('tab', { name: 'Rendered preview', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { __researchInjected?: boolean }).__researchInjected)).toBeUndefined();
  expect(requests).toEqual([]);
});

test('a failed continuation retains actual custom text and retry does not accept the answer twice', async ({ page }, info) => {
  const { id, session } = await open(page, `model failing ${info.project.name}`);
  await page.getByRole('radio', { name: /Other/ }).check();
  await customAnswer(page).fill('fail once after answering; I want to process my own offline ledger');
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.getByRole('checkbox', { name: /Measure memory/ }).check();
  await page.getByRole('button', { name: 'Submit all answers', exact: true }).click();
  const failure = page.getByRole('alert').filter({ hasText: 'The model response did not complete normally. Generated artifacts were not saved.' });
  await expect(failure).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit all answers', exact: true })).toHaveCount(0);
  const before = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value;
  expect(before.questions![0]!.state).toBe('answered');
  expect(before.questions![0]!.answers![0]!.customText).toBe('fail once after answering; I want to process my own offline ledger');
  await composer(page).fill('New draft written while the model reply was retried');
  await shot(page, info, 'failure');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(composer(page)).toHaveValue('New draft written while the model reply was retried');
  const after = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value;
  expect(after.questions).toEqual(before.questions);
  expect(after.messages.filter((m) => m.role === 'user')).toHaveLength(2);
  expect(after.messages.at(-1)!.retryOf).toBe(before.messages.at(-1)!.id);
  expect(after.messages.find((m) => m.status === 'error')).toEqual(before.messages.find((m) => m.status === 'error'));
  expect((await business<Workspace>(page, `/spaces/${id}`)).value.runs).toHaveLength(3);
  await page.reload();
  await expect(confirm(page)).toBeEnabled();
  await expect(composer(page)).toBeEnabled();
  await expect(failure).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await shot(page, info, 'retry-recovered');
});

for (const count of [1, 4] as const) test(`one visible question preserves distinct custom answers and handles ${count} questions`, async ({ page }, info) => {
  const { id, session } = await open(page, `${count === 1 ? 'single question' : 'four questions'} ${info.project.name}`);
  const submit = page.getByRole('button', { name: 'Submit all answers', exact: true });
  const navigation = page.getByRole('navigation', { name: 'Question navigation', exact: true });
  const texts = ['First build an anonymized ledger CLI', 'Failure samples and block boundaries', 'First try synthetic multilingual records', 'Test logs combined with explanations'];
  const types = ['radio', 'checkbox', 'radio', 'checkbox'] as const;
  await expect(navigation).toHaveCount(count === 1 ? 0 : 1);
  const rightInset = await submit.evaluate((button) =>
    button.closest('form')!.getBoundingClientRect().right - button.getBoundingClientRect().right);
  expect(Math.abs(rightInset)).toBeLessThanOrEqual(1);
  for (let index = 0; index < count; index++) {
    await expect(page.locator('fieldset')).toHaveCount(1);
    if (count > 1) await expect(navigation.getByRole('status')).toContainText(`Question ${index + 1} / ${count}`);
    await page.getByRole(types[index]!, { name: /Other/ }).check();
    await customAnswer(page).fill(texts[index]!);
    if (index < count - 1) {
      await expect(submit).toBeDisabled();
      await navigation.getByRole('button', { name: 'Next', exact: true }).click();
    }
  }
  await expect(submit).toBeEnabled();
  if (count > 1) {
    await expect(navigation.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
    await shot(page, info, 'many-last');
    for (let index = count - 2; index >= 0; index--) {
      await navigation.getByRole('button', { name: 'Previous', exact: true }).click();
      await expect(customAnswer(page)).toHaveValue(texts[index]!);
    }
    await expect(navigation.getByRole('button', { name: 'Previous', exact: true })).toBeDisabled();
  } else await shot(page, info, 'single');
  await submit.click(); // Submitting from the first question still includes every answer.
  await expect(confirm(page)).toBeEnabled();
  const saved = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value;
  expect(saved.questions![0]!.questions).toHaveLength(count);
  expect(saved.questions![0]!.answers!.map((answer) => answer.customText)).toEqual(texts.slice(0, count));
  expect(saved.questions![0]!.answers!.map((answer) => answer.optionIds)).toEqual(Array.from({ length: count }, () => []));
  expect(saved.messages.filter((message) => message.role === 'user')).toHaveLength(2);
});

test('table edits supersede old questions and reject stale answers without forcing technology metadata', async ({ page }, info) => {
  const { id, session } = await open(page, `old questions ${info.project.name}`);
  const round = (await business<SessionDetail>(page, `/spaces/${id}/sessions/${session}`)).value.questions![0]!;
  // The editor copies the table when it opens, so wait until the drafted rows are on screen.
  await expect(page.locator('td, dd').filter({ hasText: /^Twice a week, 30 minutes each$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('User re-check: half an hour on weekends');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('summary').filter({ hasText: 'Clarifying questions · Superseded' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Submit all answers', exact: true })).toHaveCount(0);
  const stale = await business(page, `/spaces/${id}/sessions/${session}/questions/${round.id}/answer`, {
    answers: round.questions.map((q) => ({ questionId: q.id, optionIds: [q.options[0]!.id], customText: '' })),
  });
  expect(stale.status).toBe(409);
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await expect(page.getByLabel('Type of learning subject', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Question 5', { exact: true }).fill('What is still undecided?');
  await page.getByLabel('Answer 5', { exact: true }).fill('The version is undecided for now; check it again after research.');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await shot(page, info, 'editing');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('cell', { name: 'The version is undecided for now; check it again after research.', exact: true })).toBeVisible();
  await expect(confirm(page)).toBeEnabled();
  const current = (await business<Workspace>(page, `/spaces/${id}`)).value;
  expect(current.requirement.value.rows).toHaveLength(5);
  expect(current.requirement.value.rows[4]).toEqual({ question: 'What is still undecided?', answer: 'The version is undecided for now; check it again after research.' });
  expect(current.requirement.intake).toBeUndefined();
  expect(current.runs).toHaveLength(1);
});

test('the two-column table supports arbitrary questions, add/remove, blank answers and one whole-table document reference', async ({ page }, info) => {
  const { id, ref } = await researched(page, `lightweight requirement table ${info.project.name}`);
  const table = page.getByRole('table', { name: 'Learning requirements', exact: true });
  await expect(table.getByRole('columnheader')).toHaveText(['Question', 'Answer']);
  await expect(table.getByRole('row')).toHaveCount(5);
  await shot(page, info, 'qa-table');
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Question 1', { exact: true }).fill('What practical difficulty should this solve?');
  await page.getByLabel('Answer 1', { exact: true }).fill('Locate corrupted records in a multilingual ledger and keep line numbers.');
  await page.getByRole('button', { name: 'Remove row 2', exact: true }).click();
  await expect(page.getByLabel('Answer 2', { exact: true })).toHaveValue('Handle bad input in a local ledger');
  await page.getByRole('button', { name: 'Add question', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByLabel('Question 4', { exact: true }).fill('Is anything undecided for now?');
  await expect(page.getByLabel('Answer 4', { exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await shot(page, info, 'qa-editor');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(confirm(page)).toBeEnabled();
  const current = (await business<Workspace>(page, `/spaces/${id}`)).value;
  expect(current.requirement.value.rows).toEqual([
    { question: 'What practical difficulty should this solve?', answer: 'Locate corrupted records in a multilingual ledger and keep line numbers.' },
    { question: 'What do you want to accomplish?', answer: 'Handle bad input in a local ledger' },
    { question: 'Schedule?', answer: 'Twice a week, 30 minutes each' },
    { question: 'Is anything undecided for now?', answer: '' },
  ]);
  expect(current.requirement.intake).toEqual({ researchRef: ref });
  await page.reload();
  await expect(table.getByRole('cell', { name: 'Is anything undecided for now?', exact: true })).toBeVisible();
  await expect(table.getByRole('cell', { name: 'To be added', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('aside').scrollIntoViewIfNeeded();
  await expect(table).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Fullscreen preview', exact: true })).toBeInViewport();
  await expect(confirm(page)).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, info, 'qa-narrow');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  for (let count = 4; count > 0; count--) await page.getByRole('button', { name: 'Remove row 1', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(confirm(page)).toBeDisabled();
  await expect(table).toHaveCount(0);
  await shot(page, info, 'qa-empty');
  const empty = (await business<Workspace>(page, `/spaces/${id}`)).value;
  expect(empty.requirement.value).toEqual({ rows: [] });
  expect(empty.requirement.intake).toEqual({ researchRef: ref });
  expect((await business(page, `/spaces/${id}/requirement`, { ...empty.requirement, confirmed: true })).status).toBe(422);
});

test('fullscreen Markdown supports rendered/source modes, dirty-close protection and one durable save after a lost receipt', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const { id, saved, ref, dossier } = await researched(page, `fullscreen Markdown ${info.project.name}`);
  const trigger = page.getByRole('button', { name: 'Fullscreen preview', exact: true });
  await trigger.click();
  const modal = page.getByRole('dialog', { name: 'Research preview', exact: true });
  const raw = modal.getByLabel('Markdown source content', { exact: true });
  await expect(modal.getByRole('heading', { name: 'Cedar (acceptance fixture project) 4.7.2', exact: true })).toBeVisible();
  await expect(modal.getByRole('table')).toContainText('Node 24');
  await expect(modal.locator('pre')).toHaveText('  parse("a");\n');
  const geometry = await modal.boundingBox();
  expect(geometry).not.toBeNull();
  expect(Math.abs(geometry!.x + geometry!.width / 2 - 720)).toBeLessThan(2);
  expect(Math.abs(geometry!.y + geometry!.height / 2 - 500)).toBeLessThan(2);
  expect(geometry!.width).toBeGreaterThan(1000); expect(geometry!.height).toBeGreaterThan(850);
  const backdrop = await page.locator('[data-slot="dialog-overlay"]').evaluate((element) => {
    const style = getComputedStyle(element);
    return { filter: style.backdropFilter, background: style.backgroundColor };
  });
  expect(backdrop.filter).toMatch(/blur\((?!0px)/);
  expect(backdrop.background).toMatch(/0\.2\b|20%/);
  await shot(page, info, 'markdown-preview');
  await modal.getByRole('tab', { name: 'Markdown source', exact: true }).click();
  await expect(raw).toHaveValue(dossier.content);
  await expect(raw).toHaveJSProperty('readOnly', true);
  await shot(page, info, 'markdown-source');
  await modal.getByRole('button', { name: 'Edit', exact: true }).click();
  await expect(raw).toHaveJSProperty('readOnly', false);
  await expect(modal.getByRole('button', { name: 'Save changes', exact: true })).toBeDisabled();
  const content = '# Cedar (acceptance fixture project) 4.7.2\n\n## Learning focus I added\n\nFirst handle the multilingual ledger and compare whole-file with chunked parsing.\n\n- Keep line numbers of corrupted records\n- Compare memory usage\n\n| Environment | Version |\n| --- | --- |\n| Node | 24 |\n\n```ts\n  parse("multilingual ledger");\n```\n\n[Official documentation](https://docs.example.org/cedar/4.7.2)\n';
  await raw.fill(content);
  await shot(page, info, 'markdown-edit');
  await page.keyboard.press('Escape');
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('alert')).toHaveText('You have unsaved changes. Discard and close?');
  await modal.getByRole('button', { name: 'Keep editing', exact: true }).click();
  await expect(raw).toHaveValue(content);
  await modal.getByRole('tab', { name: 'Rendered preview', exact: true }).click();
  await expect(modal.getByRole('heading', { name: 'Learning focus I added', exact: true })).toBeVisible();
  expect((await business<ResearchDossier>(page, `/spaces/${id}/research/${ref.id}/1`)).value.content).toBe(dossier.content);

  const keys: string[] = [];
  await page.route(`**/spaces/${id}/research/${ref.id}/1`, async (route) => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    keys.push(route.request().headers()['idempotency-key']!);
    if (keys.length === 1) { await route.fetch(); await route.abort(); } else await route.continue();
  });
  await modal.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(modal.getByRole('alert')).toContainText('Your input is preserved.');
  await modal.getByRole('tab', { name: 'Markdown source', exact: true }).click();
  await expect(raw).toHaveValue(content);
  await modal.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(modal.getByRole('status').filter({ hasText: 'Saved · Revision 2' })).toBeVisible();
  await expect(modal).toBeVisible();
  expect(keys).toHaveLength(2); expect(keys[1]).toBe(keys[0]);
  const current = (await business<Workspace>(page, `/spaces/${id}`)).value;
  expect(current.requirement.revision).toBe(saved.requirement.revision + 1);
  expect(current.requirement.confirmed).toBe(false);
  expect(current.requirement.intake!.researchRef).toEqual({ id: ref.id, revision: 2 });
  expect((await business<ResearchDossier>(page, `/spaces/${id}/research/${ref.id}/2`)).value).toMatchObject({ content, runId: null });
  expect((await business(page, `/spaces/${id}/research/${ref.id}/3`)).status).toBe(404);
  await modal.getByRole('tab', { name: 'Rendered preview', exact: true }).click();
  await expect(modal.getByRole('heading', { name: 'Learning focus I added', exact: true })).toBeVisible();
  await shot(page, info, 'markdown-saved');
  await modal.getByRole('button', { name: 'Close research preview', exact: true }).click();
  await expect(modal).not.toBeVisible(); await expect(trigger).toBeFocused();
  await page.reload();
  await page.getByRole('button', { name: 'Fullscreen preview', exact: true }).click();
  await modal.getByRole('tab', { name: 'Markdown source', exact: true }).click();
  await expect(raw).toHaveValue(content); await expect(raw).toHaveJSProperty('readOnly', true);
  const download = page.waitForEvent('download');
  await modal.getByRole('button', { name: 'Close research preview', exact: true }).click();
  await page.getByRole('button', { name: 'Export Markdown', exact: true }).click();
  const file = await download, filePath = `artifacts/adaptive-edited-${info.project.name}.md`;
  expect(file.suggestedFilename()).toBe(`research-${ref.id}-v2.md`);
  await file.saveAs(filePath); expect(readFileSync(filePath, 'utf8')).toBe(content);
  expect(errors).toEqual([]);
});

test('a stale fullscreen edit retains input and cannot overwrite another saved document', async ({ page }, info) => {
  const { id, ref, dossier } = await researched(page, `material conflict ${info.project.name}`);
  await page.getByRole('button', { name: 'Fullscreen preview', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Research preview', exact: true });
  await modal.getByRole('button', { name: 'Edit', exact: true }).click();
  const raw = modal.getByLabel('Markdown source content', { exact: true });
  const draft = '# Unsaved window draft\n\nThis note must not be lost.';
  await raw.fill(draft);
  const newer = '# Change made elsewhere\n\nKeep this saved content.';
  expect((await business(page, `/spaces/${id}/research/${ref.id}/1`, { content: newer })).status).toBe(200);
  await modal.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(modal.getByRole('alert')).toContainText('The content has changed');
  await expect(raw).toHaveValue(draft);
  await expect(modal.getByRole('button', { name: 'Save changes', exact: true })).toBeEnabled();
  expect((await business<ResearchDossier>(page, `/spaces/${id}/research/${ref.id}/2`)).value.content).toBe(newer);
  expect((await business<ResearchDossier>(page, `/spaces/${id}/research/${ref.id}/1`)).value.content).toBe(dossier.content);
  expect((await business(page, `/spaces/${id}/research/${ref.id}/3`)).status).toBe(404);
  await modal.getByRole('button', { name: 'Close research preview', exact: true }).click();
  await expect(modal.getByRole('alert').filter({ hasText: 'Unsaved changes' })).toHaveText('You have unsaved changes. Discard and close?');
  await shot(page, info, 'markdown-conflict');
  await modal.getByRole('button', { name: 'Discard and close', exact: true }).click();
  await expect(modal).not.toBeVisible();
});

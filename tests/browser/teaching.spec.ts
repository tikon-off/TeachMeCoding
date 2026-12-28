import { expect, test, type Page } from '@playwright/test';
import type { AgentContext, AgentDisplayPart, RunEvent, SessionDetail, UnitDetail } from '../../packages/contracts/src/workspace';

test.use({ viewport: { width: 1440, height: 1000 }, contextOptions: { reducedMotion: 'reduce' } });
async function create(page: Page, goal: string) {
  await page.goto('/');
  await page.getByLabel('What would you like to learn?', { exact: true }).fill(goal);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByLabel('Learning space name', { exact: true })).toHaveValue(goal.slice(0, 80));
}
async function send(page: Page, text: string) {
  await page.getByLabel('Reply to Agent', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}

async function contextShot(page: Page, state: string, project: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    // Floating placement follows the new height when status text changes.
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  const popup = (await page.locator('[data-slot="context-content"]').boundingBox())!;
  const trigger = (await page.getByRole('button', { name: 'View context usage', exact: true }).boundingBox())!;
  const viewport = page.viewportSize()!;
  const x = Math.max(0, Math.min(popup.x, trigger.x) - 12), y = Math.max(0, Math.min(popup.y, trigger.y) - 12);
  await page.screenshot({ path: `artifacts/context-${state}-${project}.png`, animations: 'disabled', clip: { x, y,
    width: Math.min(viewport.width, Math.max(popup.x + popup.width, trigger.x + trigger.width) + 12) - x,
    height: Math.min(viewport.height, Math.max(popup.y + popup.height, trigger.y + trigger.height) + 12) - y } });
}

// Browser-only public projection fixtures; the underlying test server is disposable.
async function mockToolRun(page: Page, goal: string, parts: AgentDisplayPart[], live = false, context?: AgentContext) {
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const saved = await workspace(page, goal);
  const runId: string = saved.runs[0].id;
  await page.route(`**/api/spaces/${saved.id}`, async (route) => {
    const response = await route.fetch(), body = await response.json();
    if (live) body.runs = body.runs.map((run: { id: string }) => run.id === runId ? { ...run, state: 'running' } : run);
    await route.fulfill({ response, json: body });
  });
  await page.route(`**/api/spaces/${saved.id}/sessions/*`, async (route) => {
    const response = await route.fetch(), body = await response.json() as SessionDetail;
    body.messages = body.messages.map((message) => message.id === runId
      ? { ...message, parts, ...(context ? { context } : {}), sequence: 1000, status: live ? 'streaming' : 'done' } : message);
    await route.fulfill({ response, json: body });
  });
  if (live) await page.addInitScript((runId) => {
    const original = window.fetch;
    window.fetch = async (input, init) => String(input).includes(`/runs/${runId}/stream?after=`)
      ? new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(': opened\n\n'));
        window.addEventListener('tool-test-event', (event) => controller.enqueue(new TextEncoder().encode(
          `data: ${JSON.stringify((event as CustomEvent).detail)}\n\n`)));
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      } }), { headers: { 'Content-Type': 'text/event-stream' } })
      : original(input, init);
  }, runId);
  await page.reload();
  await expect(page.getByTestId('tool-call-group')).toBeVisible();
  return runId;
}

for (const theme of ['light', 'dark'] as const) {
  test(`tool groups bound long interleaved histories and retain failures (${theme})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: theme });
    const parts: AgentDisplayPart[] = [{ type: 'text', id: 'intro', text: 'Check the public files.' }];
    for (let index = 0; index < 20; index++) {
      if (index === 5) parts.push({ type: 'text', id: 'middle', text: 'Keep checking the other files.' });
      if (index === 10) parts.push({ type: 'reasoning', id: 'thought', text: 'Review the call log.', status: 'done' });
      parts.push({ type: 'tool', id: `call-${index}`, name: ['ls', 'read', 'grep'][index % 3]!,
        input: { path: `src/file-${index}.ts`, limit: 7 },
        status: index === 3 ? 'error' : index === 7 ? 'interrupted' : index === 19 ? 'running' : 'done' });
    }
    parts.push({ type: 'text', id: 'outcome', text: 'The public result still appears outside the tool group.' });
    await mockToolRun(page, `generic tool grouping ${theme} ${info.project.name}`, parts);
    const group = page.getByTestId('tool-call-group'), toggle = group.getByRole('button', { name: 'Tool calls', exact: true });
    await expect(group).toHaveCount(1);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(group).toContainText('20 calls');
    await expect(group).toContainText('17 succeeded');
    await expect(group.getByTestId('tool-call-issues')).toContainText('1 failed · 1 interrupted');
    await expect(page.getByTestId('tool-call-history')).toHaveCount(0);
    await expect(page.getByText('Keep checking the other files.', { exact: true })).toBeVisible();
    await expect(page.getByText('The public result still appears outside the tool group.', { exact: true })).toBeVisible();
    expect((await group.boundingBox())!.height).toBeLessThan(130);
    await group.screenshot({ path: `artifacts/tool-group-collapsed-${theme}-${info.project.name}.png` });
    await toggle.focus();
    await page.keyboard.press('Enter');
    const history = group.getByTestId('tool-call-history');
    await expect(group.getByTestId('tool-call')).toHaveCount(20);
    expect(await group.getByTestId('tool-call').evaluateAll((els) => els.map((el) => el.getAttribute('data-call-id'))))
      .toEqual(Array.from({ length: 20 }, (_, index) => `call-${index}`));
    expect((await history.boundingBox())!.height).toBeLessThanOrEqual(320);
    expect(await history.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    const first = group.getByTestId('tool-call').first();
    await first.getByRole('button').click();
    await expect(first.locator('pre')).toContainText('"path": "src/file-0.ts"');
    await expect(first.locator('pre')).toContainText('"limit": 7');
    await expect(first.getByText('Arguments', { exact: true })).toHaveCount(0);
    await expect(group.getByText('Returned', { exact: true })).toHaveCount(0);
    await group.screenshot({ path: `artifacts/tool-group-expanded-${theme}-${info.project.name}.png` });
    await history.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    await expect(group.getByTestId('tool-call').last().getByText('Running', { exact: true })).toBeVisible();
    await toggle.click();
    await expect(group.getByTestId('tool-call-issues')).toBeVisible();
    await page.reload();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(group).toContainText('20 calls');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`tool ticker advances on invocation IDs, not argument updates (${reducedMotion})`, async ({ page }, info) => {
    await page.emulateMedia({ reducedMotion });
    const runId = await mockToolRun(page, `tool scrolling ${reducedMotion} ${info.project.name} ${info.repeatEachIndex}`, [
      { type: 'tool', id: 'first', name: 'ls', input: {}, status: 'done' },
      { type: 'tool', id: 'second', name: 'read', input: { path: 'src/index.ts' }, status: 'running' },
    ], true);
    const group = page.getByTestId('tool-call-group');
    const ticker = group.getByTestId('tool-call-ticker');
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(ticker.locator('code')).toHaveText('read');
    const emit = (seq: number, data: RunEvent['data']) => page.evaluate((event) => {
      window.dispatchEvent(new CustomEvent('tool-test-event', { detail: event }));
    }, { runId, seq, data });
    await emit(1001, { type: 'tool', callId: 'second', name: 'read', phase: 'end' });
    await expect(group).toContainText('2 succeeded');
    const frames = await ticker.evaluate(async (el, runId) => {
      const old = el.querySelector('code')!;
      const group = el.closest('[data-testid="tool-call-group"]')!;
      const height = group.getBoundingClientRect().height;
      window.dispatchEvent(new CustomEvent('tool-test-event', { detail: { runId, seq: 1002,
        data: { type: 'tool', callId: 'third', name: 'grep', phase: 'input', inputDelta: '{' } } }));
      const frames = [], start = performance.now();
      while (performance.now() - start < 350) {
        await new Promise(requestAnimationFrame);
        const current = el.querySelector<HTMLElement>('[data-call-id="third"]');
        frames.push({ oldY: old.isConnected ? old.getBoundingClientRect().y - el.getBoundingClientRect().y : null,
          newY: current ? current.getBoundingClientRect().y - el.getBoundingClientRect().y : null,
          height: group.getBoundingClientRect().height - height });
      }
      return frames;
    }, runId);
    expect(frames.every((frame) => Math.abs(frame.height) < 0.5)).toBe(true);
    if (reducedMotion === 'no-preference') {
      expect(frames.some((frame) => frame.oldY !== null && frame.oldY < -1 && frame.newY !== null && frame.newY > 1)).toBe(true);
    } else {
      expect(frames.every((frame) => frame.newY === null || Math.abs(frame.newY) < 0.5)).toBe(true);
    }
    await expect(ticker.locator('[data-call-id="second"]')).toHaveCount(0);
    const current = ticker.locator('[data-call-id="third"]');
    await expect(current).toHaveText('grep');
    await expect(group).toContainText('3 calls');
    await current.evaluate((el) => el.setAttribute('data-retained', 'yes'));
    await emit(1003, { type: 'tool', callId: 'third', name: 'grep', phase: 'input', inputDelta: '"pattern":"export"}' });
    await emit(1004, { type: 'tool', callId: 'third', name: 'grep', phase: 'start', input: { pattern: 'export' } });
    await expect(group).toContainText('3 calls');
    await expect(group).toContainText('2 succeeded');
    await expect(current).toHaveAttribute('data-retained', 'yes');
    await expect(ticker.locator('[data-call-id="second"]')).toHaveCount(0);
    await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
    await group.getByTestId('tool-call').first().getByRole('button').click();
    // A repeated tool name is still a new invocation. Open history must stay open.
    await emit(1005, { type: 'tool', callId: 'third', name: 'grep', phase: 'end' });
    await emit(1006, { type: 'tool', callId: 'fourth', name: 'grep', phase: 'start', input: { pattern: 'import' } });
    await expect(group.getByTestId('tool-call')).toHaveCount(4);
    await expect(group.getByTestId('tool-call').first().locator('pre')).toBeVisible();
    await expect(ticker.locator('[data-call-id="fourth"]')).toHaveText('grep');
    await expect(ticker.locator('[data-call-id="third"]')).toHaveCount(0);
    // Replay of an old sequence does not create a duplicate invocation.
    await emit(1006, { type: 'tool', callId: 'duplicate', name: 'read', phase: 'start' });
    await expect(group).toContainText('4 calls');
    await expect(group.getByTestId('tool-call')).toHaveCount(4);
  });
}

test('formal intake uses streamed API output, editable drafts and explicit confirmation', async ({ page }, info) => {
  test.setTimeout(60000);
  const opening = `I want to build a command-line tool; I have Python automation experience, 3 hours a week, and plan to finish in 6 weeks.${info.project.name}`;
  await create(page, opening);
  await expect(page.getByText(opening, { exact: true })).toHaveCount(1);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await expect(page.locator('td, dd').filter({ hasText: /^Python automation experience$/ })).toBeVisible();
  await expect(page.locator('td, dd').filter({ hasText: opening })).toHaveCount(0);
  await expect(page.getByLabel('Reply to Agent', { exact: true })).toHaveValue('');
  await page.screenshot({ path: `artifacts/intake-opening-${info.project.name}.png`, animations: 'disabled' });
  let dropped = false;
  await page.route('**/sessions/*/runs', async (route) => {
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await send(page, 'I have Python automation experience, 3 hours a week, and want to build a command-line tool in 6 weeks');
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Reply to Agent', { exact: true }).fill('New draft written during the request retry');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('td, dd').filter({ hasText: /^Python automation experience$/ })).toBeVisible();
  await expect(page.locator('td, dd').filter({ hasText: /^3 hours a week for 6 weeks$/ })).toBeVisible();
  await expect(page.getByLabel('Reply to Agent', { exact: true })).toHaveValue('New draft written during the request retry');
  await expect(page.getByText('I have Python automation experience, 3 hours a week, and want to build a command-line tool in 6 weeks', { exact: true })).toHaveCount(1);
  // The retried run drafts the same table, so only the end of the run shows that it has committed.
  // Saving earlier races that commit and the server rightly answers 409 (see the empty-requirements test).
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('4 hours a week');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('td, dd').filter({ hasText: /^4 hours a week$/ })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-intake-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await expect(page.getByText(`Planning a Learning path for “${opening.slice(0, 80)}”`, { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Learning requirements', exact: true })).toHaveCount(0);
  await expect(page.getByText('No Learning path yet', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  await expect(page.getByTestId('route-proposal')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirm Learning path changes', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  await expect(page.locator('td, dd').filter({ hasText: /^4 hours a week$/ })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-route-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  const lesson = page.locator('.lesson-prose');
  await expect(lesson.getByRole('alert').filter({ hasText: 'This example has not been run on this machine yet.' })).toBeVisible();
  await expect(lesson.getByRole('region', { name: 'Try it yourself', exact: true })).toContainText('Compare passing zero arguments with passing two.');
  await expect(lesson.locator('details[open]')).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByPlaceholder('Share your thoughts…', { exact: true }).fill('What is the difference between reading and validating arguments?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Adopt conclusion', exact: true }).click();
  await expect(page.getByText('Learning conclusion · Adopted', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-tutor-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Undo adoption', exact: true }).click();
  await expect(page.getByText('Learning conclusion · Not yet adopted', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start Unit Assessment', exact: true }).click();
  await expect(page.getByText('Explain where command-line arguments come from', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled();
  await page.getByLabel('Your answer', { exact: true }).fill('Fixed submission: passed in by the caller of the program');
  await page.getByRole('button', { name: 'Load starter code', exact: true }).click();
  await expect(page.getByLabel('Edit Code answer', { exact: true })).toHaveText('import sys\n', { useInnerText: true });
  await page.getByLabel('Edit Code answer', { exact: true }).fill('print(2)');
  const submitted = page.waitForRequest((request) => request.method() === 'POST' && /\/units\/[^/]+\/tasks$/.test(request.url())
    && request.postDataJSON().kind === 'evaluation');
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  expect((await submitted).postDataJSON().execute).toBe(true);
  await expect(page.getByText('Running and evaluating a fixed submission. You can keep editing a new draft.', { exact: true })).toBeVisible();
  // Hold the terminal refresh at an older saved revision while the user saves a new draft.
  let captured = false, release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const unit = new URL(page.url()).searchParams.get('unit');
  await page.route(`**/units/${unit}`, async (route) => {
    if (captured) return route.continue();
    const response = await route.fetch(); captured = true;
    await held; await route.fulfill({ response });
  });
  try {
    await expect.poll(() => captured, { timeout: 15000 }).toBe(true);
    await page.getByLabel('Your answer', { exact: true }).fill('New draft written during evaluation');
    await page.getByRole('button', { name: 'Save answer draft', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Save answer draft', exact: true })).toBeDisabled();
    await page.screenshot({ path: `artifacts/teaching-evaluating-${info.project.name}.png`, animations: 'disabled' });
  } finally { release(); }
  await expect(page.getByText('Some parts still need changes', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(page.getByText('Output from 1 check did not match the question’s requirements.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'View my answers', exact: true }).click();
  await expect(page.getByText('Fixed submission: passed in by the caller of the program', { exact: true })).toBeVisible();
  await expect(page.getByText('What you did well', { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.screenshot({ path: `artifacts/teaching-code-mismatch-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Take Assessment again', exact: true }).click();
  await expect(page.getByLabel('Your answer', { exact: true })).toHaveValue('New draft written during evaluation');
  await expect(page.getByRole('button', { name: 'Save answer draft', exact: true })).toBeDisabled();
  await expect(page.getByText('Unit Assessment · Attempt 2', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Your answer', { exact: true })).toHaveValue('New draft written during evaluation');
});

test('long Markdown questions and omitted grading arrays remain usable after save and reload', async ({ page }, info) => {
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  await create(page, `lightweight assessment check ${info.project.name}`);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start Unit Assessment', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Long question stem check', exact: true })).toBeVisible();
  await expect(page.getByText('Explain how empty input is handled', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load starter code', exact: true })).toHaveCount(0);
  const readUnit = () => page.evaluate(async () => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const query = new URL(location.href).searchParams;
    return (await fetch(`/api/spaces/${query.get('space')}/units/${query.get('unit')}`, { headers: { 'X-RMHTC-Token': token } })).json();
  });
  const unit = await readUnit();
  expect(unit.assessment.q1.length).toBeGreaterThan(200);
  expect(unit.assessment.q1).toMatch(/^  ## Long question stem check\n/);
  expect(unit.assessment.starter).toBe(''); expect(unit.assessment.execution).toBeUndefined();
  await page.screenshot({ path: `artifacts/minor-assessment-long-${info.project.name}.png`, animations: 'disabled' });
  await page.getByLabel('Your answer', { exact: true }).fill('Passed in by the caller.');
  await page.getByLabel('Analysis answer', { exact: true }).fill('Zero inputs and two inputs differ.');
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  await expect(page.getByText('Please add an explanation for different inputs.', { exact: true })).toBeVisible({ timeout: 15000 });
  const record = (await readUnit()).records[0];
  expect(record.result).toBe('needs_work'); expect(record.valid).toBe(true);
  expect(record.verification).toBe('non-execution');
  for (const key of ['mastered', 'concerns', 'evidence', 'toVerify']) expect(record[key]).toEqual([]);
  await page.reload();
  await expect(page.getByText('Please add an explanation for different inputs.', { exact: true })).toBeVisible();
  await expect(page.getByText('Additional feedback', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/minor-assessment-minimal-result-${info.project.name}.png`, animations: 'disabled' });
  expect(errors).toEqual([]);
});

test('stream survives page reload and session switching; stop and model failure remain visible', async ({ page }, info) => {
  const opening = `slow explanation ${info.project.name}`;
  await create(page, opening);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(page.getByText('Organizing step by step. ', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-stream-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Switch conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'New conversation', exact: true }).click();
  await expect(page.getByText(opening, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Switch conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: /^Learning requirements/ }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText(/^Generation stopped/)).toBeVisible();
  await send(page, 'OAuth renewal failure');
  const failure = page.getByRole('alert').filter({ hasText: 'Your openrouter sign-in has expired. Sign in again in the app settings.' });
  await expect(failure).toBeVisible();
  await expect(page.locator('body')).not.toContainText('PRIVATE-OAUTH-TOKEN');
  await failure.screenshot({ path: `artifacts/oauth-conversation-failure-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(failure).toBeVisible();
  await expect(page.getByText('OAuth renewal failure', { exact: true })).toHaveCount(1);
});

test('reasoning assessment failure retries the same attempt; expired evidence stays historical', async ({ page }, info) => {
  test.setTimeout(60000);
  await create(page, `pure reasoning ${info.project.name}`);
  await expect(page.locator('td, dd').filter({ hasText: /^Python automation experience$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start Unit Assessment', exact: true }).click();
  await page.getByLabel('Analysis answer', { exact: true }).fill('Zero arguments carry no user input; two arguments carry two strings.');
  await page.getByLabel('Your answer', { exact: true }).fill('FAIL-ONCE: the caller');
  await page.screenshot({ path: `artifacts/teaching-reasoning-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  await expect(page.getByText('The task failed or was interrupted. Original questions and answers are preserved.', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-task-failure-${info.project.name}.png`, animations: 'disabled' });
  await page.getByLabel('Your answer', { exact: true }).fill('NEW-DRAFT');
  await page.getByRole('button', { name: info.project.name === 'development' ? 'Retry' : 'Retry original task', exact: true }).click();
  await expect(page.getByText('Assessment passed', { exact: true })).toBeVisible({ timeout: 15000 });
  await page.getByRole('button', { name: 'View my answers', exact: true }).click();
  await expect(page.getByText('FAIL-ONCE: the caller', { exact: true })).toBeVisible();
  await expect(page.getByText(/attempt 1/i)).toBeVisible();
  await expect(page.getByText('Analysis question', { exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/teaching-nonexecution-result-${info.project.name}.png`, animations: 'disabled' });
  const changed = await page.evaluate(async () => {
    const id = new URLSearchParams(location.search).get('space');
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() };
    const workspace = await (await fetch(`/api/spaces/${id}`, { headers })).json();
    return (await fetch(`/api/spaces/${id}/requirement`, { method: 'POST', headers, body: JSON.stringify({ ...workspace.requirement,
      value: { rows: [...workspace.requirement.value.rows, { question: 'Additional plan?', answer: 'The changed plan' }] } }) })).status;
  });
  expect(changed).toBe(200);
  await page.reload();
  await expect(page.getByText('This result is based on an older version. Please take the Assessment again', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Next Unit/ })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/teaching-expired-${info.project.name}.png`, animations: 'disabled' });
});

test('a lost opening response retries one space, message and automatically started run', async ({ page }, info) => {
  const opening = `create response lost ${info.project.name}`;
  let dropped = false, submittedRuns = 0;
  page.on('request', (request) => { if (request.method() === 'POST' && /\/sessions\/[^/]+\/runs$/.test(request.url())) submittedRuns++; });
  await page.route('**/api/spaces', async (route) => {
    if (route.request().method() === 'POST' && !dropped) { dropped = true; await route.fetch(); await route.abort(); }
    else await route.continue();
  });
  await page.goto('/');
  await page.getByLabel('What would you like to learn?', { exact: true }).fill(opening);
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByLabel('What would you like to learn?', { exact: true })).toHaveValue(opening);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText(opening, { exact: true })).toHaveCount(1);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.reload();
  await expect(page.getByText(opening, { exact: true })).toHaveCount(1);
  const counts = await page.evaluate(async (name) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token };
    const spaces = await (await fetch('/api/spaces', { headers })).json();
    const workspace = await (await fetch(`/api/spaces/${new URL(location.href).searchParams.get('space')}`, { headers })).json();
    return { spaces: spaces.filter((space: { name: string }) => space.name === name).length, runs: workspace.runs.length };
  }, opening);
  expect(counts).toEqual({ spaces: 1, runs: 1 });
  expect(submittedRuns).toBe(0);
});

test('unit access follows published courseware and lesson generation reads earlier material on demand', async ({ page }, info) => {
  const goal = `sequential lessons ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  const initial = await workspace(page, goal), [first, second] = initial.route.content.stages[0].units;
  const row = (title: string) => page.locator('li').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: title }) });
  const secondRow = row('Errors and output');
  await expect(secondRow.getByRole('button', { name: 'Locked', exact: true })).toBeDisabled();
  await expect(secondRow).toContainText('Unlocks when all preceding Lessons are saved; passing Assessments is not required');
  const denied = await page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const response = await fetch(`/api/spaces/${space}/units/${unit}/tasks`, { method: 'POST',
      headers: { 'X-RMHTC-Token': token, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ kind: 'lesson', revision: 0 }) });
    return { status: response.status, body: await response.json() };
  }, { space: initial.id, unit: second.id });
  expect(denied.status).toBe(422); expect(denied.body.code).toBe('UNIT_LOCKED');
  for (const tab of ['unit', 'assessment', 'result']) {
    await page.goto(`/?space=${initial.id}&unit=${second.id}&tab=${tab}`);
    await expect(page.getByRole('heading', { name: goal, exact: true })).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'Returned to the Learning path' })).toBeVisible();
    await expect(secondRow.getByRole('button', { name: 'Locked', exact: true })).toBeDisabled();
  }
  expect((await workspace(page, goal)).tasks).toHaveLength(0);
  // Capture the normal route without the direct-link error banner.
  await page.goto(`/?space=${initial.id}&tab=route`);
  const stage = page.locator('section').filter({ has: page.getByRole('heading', { name: /Tool basics/ }) });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    await stage.screenshot({ path: `artifacts/unit-order-locked-${theme}-${info.project.name}.png`, animations: 'disabled' });
  }
  await row('Arguments and input').getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Learning path', exact: true }).click();
  await expect(secondRow.getByRole('button', { name: 'Enter', exact: true })).toBeEnabled();
  const afterFirst = await workspace(page, goal);
  expect(afterFirst.tasks.filter((task: { kind: string }) => task.kind === 'lesson')).toHaveLength(1);
  expect(afterFirst.tasks[0].state).toBe('succeeded');
  expect(afterFirst.sessions.filter((session: { unitId: string }) => session.unitId === second.id)).toHaveLength(0);
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await expect(page.locator('html')).toHaveClass(new RegExp(theme));
    await stage.screenshot({ path: `artifacts/unit-order-unlocked-${theme}-${info.project.name}.png`, animations: 'disabled' });
  }
  await secondRow.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.locator('.lesson-prose')).toContainText('Building on the command-line arguments introduced in the previous unit');
  const evidence = await page.evaluate(async ({ space, first, second }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token };
    const work = await (await fetch(`/api/spaces/${space}`, { headers })).json();
    const task = work.tasks.find((task: { unitId: string; kind: string }) => task.unitId === second && task.kind === 'lesson');
    return {
      first: await (await fetch(`/api/spaces/${space}/units/${first}`, { headers })).json(),
      events: await (await fetch(`/api/spaces/${space}/runs/${task.id}/events`, { headers })).json(),
    };
  }, { space: initial.id, first: first.id, second: second.id });
  expect(evidence.first.records).toHaveLength(0); expect(evidence.first.assessment).toBeNull();
  expect(evidence.events.run.state).toBe('succeeded');
  const reads = evidence.events.events.filter((event: RunEvent) => event.data.type === 'tool' && event.data.phase === 'end')
    .map((event: RunEvent) => event.data.type === 'tool' ? [event.data.name, event.data.failed] : []);
  expect(reads).toContainEqual(['read_learning_route', false]);
  expect(reads).toContainEqual(['read_reference_lesson', false]);
  await page.reload();
  await expect(page.locator('.lesson-prose')).toContainText('Building on the command-line arguments introduced in the previous unit');
});

test('empty requirements are editable and late intake cannot replace saved or unsaved manual edits', async ({ page }, info) => {
  test.setTimeout(45000);
  for (const saveEarly of [false, true]) {
    await create(page, `delayed summary ${saveEarly} ${info.project.name}`);
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await expect(page.getByText('No requirements yet.', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Confirm & plan', exact: true })).toBeDisabled();
    if (!saveEarly) await page.screenshot({ path: `artifacts/intake-empty-${info.project.name}.png`, animations: 'disabled' });
    await page.getByRole('button', { name: 'Modify', exact: true }).click();
    await page.getByLabel('Question 1', { exact: true }).fill('What do you want to analyze?');
    await page.getByLabel('Answer 1', { exact: true }).fill('Manually specified: analyze log files');
    await page.getByRole('button', { name: 'Add question', exact: true }).click();
    await page.getByLabel('Question 2', { exact: true }).fill('Existing experience?');
    await page.getByLabel('Answer 2', { exact: true }).fill('Only knows SQL');
    if (saveEarly) await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15000 });
    if (!saveEarly) {
      // The tool's result has refreshed the server revision, but not this local edit.
      await expect(page.getByText('The requirement draft is updated; please check the summary on the right.', { exact: false })).toBeVisible();
      await expect(page.getByLabel('Answer 1', { exact: true })).toHaveValue('Manually specified: analyze log files');
      await expect(page.getByLabel('Answer 2', { exact: true })).toHaveValue('Only knows SQL');
      await page.screenshot({ path: `artifacts/intake-manual-${info.project.name}.png`, animations: 'disabled' });
      await page.getByRole('button', { name: 'Save', exact: true }).click();
    } else {
      // The learner's save won; the Agent's late draft is the one that is dropped, and the message says so.
      const discarded = page.getByRole('alert').filter({ hasText: 'The Agent’s draft was discarded because you edited the requirements table while it was working.' });
      await expect(discarded).toBeVisible();
      await expect(page.getByRole('alert').filter({ hasText: 'this change was not written' })).toHaveCount(0);
      // One click on Retry would run the Agent again and replace the table the learner just saved.
      await expect(discarded.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    }
    await expect(page.locator('td, dd').filter({ hasText: /^Manually specified: analyze log files$/ })).toBeVisible();
    await page.reload();
    await expect(page.locator('td, dd').filter({ hasText: /^Only knows SQL$/ })).toBeVisible();
  }
});


/** Another writer (a second tab) changes the saved table behind this page's back, so the page's revision is out of date. */
async function changeTableElsewhere(page: Page, goal: string) {
  const saved = await workspace(page, goal);
  const status = await page.evaluate(async ({ id, requirement }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const rows = requirement.value.rows.map((row: { question: string; answer: string }, index: number) => index === 0 ? { ...row, answer: 'Changed in another tab' } : row);
    const response = await fetch(`/api/spaces/${id}/requirement`, { method: 'POST', headers: { 'X-RMHTC-Token': token, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ revision: requirement.revision, value: { rows }, confirmed: false }) });
    return response.status;
  }, { id: saved.id, requirement: saved.requirement });
  expect(status).toBe(200);
}

test('a requirement save rejected as stale offers no retry of the old revision and succeeds once the page has caught up', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `stale requirement save ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('Typed against an old revision');
  await changeTableElsewhere(page, goal);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  const stale = page.getByRole('alert').filter({ hasText: 'The content has changed. Read it again before saving; this change was not written.' });
  await expect(stale).toBeVisible();
  // Resending the same stale request can never work, so the global alert must not offer it.
  await expect(stale.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Answer 4', { exact: true })).toHaveValue('Typed against an old revision');
  // The failed save refreshed the page, so saving again writes against the current revision.
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('td, dd').filter({ hasText: /^Typed against an old revision$/ })).toBeVisible();
  await expect(stale).toHaveCount(0);
  expect((await workspace(page, goal)).requirement.value.rows[3].answer).toBe('Typed against an old revision');
});
test('Confirm & plan rejected as stale offers no retry, and the next click plans against the current revision', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `stale confirm ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('PLAN-SLOW 4 hours a week');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm & plan', exact: true })).toBeEnabled();
  await changeTableElsewhere(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  const stale = page.getByRole('alert').filter({ hasText: 'The content has changed. Read it again before saving; this change was not written.' });
  await expect(stale).toBeVisible();
  await expect(stale.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  // Not a retry of the old request: the page caught up, and this click is a new one.
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await expect(page.getByText(`Planning a Learning path for “${goal}”`, { exact: true })).toBeVisible();
  await expect(stale).toHaveCount(0);
});
test('standalone planning survives reload and leaving; only later route adjustments need confirmation', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `planning recovery ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('PLAN-SLOW 4 hours a week');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  const title = page.getByText(`Planning a Learning path for “${goal}”`, { exact: true });
  await expect(title).toBeVisible();
  await expect(page.getByRole('button', { name: 'Execution progress', exact: true })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Analyze learning requirements', { exact: true })).toBeVisible();
  await expect(page.getByTestId('tool-call')).toHaveCount(0);
  await page.screenshot({ path: `artifacts/planning-initial-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(title).toBeVisible();
  await expect(page.getByLabel('Reply to Agent', { exact: true })).toHaveCount(0);
  const toolGroup = page.getByTestId('tool-call-group');
  await expect(toolGroup).toContainText('1 succeeded', { timeout: 10000 });
  await expect(toolGroup.getByRole('button', { name: 'Tool calls', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await toolGroup.getByRole('button', { name: 'Tool calls', exact: true }).click();
  const routeTool = page.getByTestId('tool-call');
  await expect(routeTool.getByText('Succeeded', { exact: true })).toBeVisible();
  await expect(page.getByText('Save the complete Learning path', { exact: true }).locator('../..')).toHaveClass(/text-foreground/);
  await expect(page.getByText('Validate Learning path structure', { exact: true }).locator('../..')).toHaveClass(/text-muted-foreground(?!\/50)/);
  await routeTool.getByRole('button').click();
  await expect(routeTool.getByText('submit_route', { exact: true })).toBeVisible();
  await expect(routeTool.locator('pre')).toContainText('"stages"');
  await expect(routeTool.locator('pre')).toContainText('"title": "Tool basics"');
  await expect(routeTool.locator('pre')).toContainText('"title": "Errors and output"');
  await expect(routeTool.locator('pre')).not.toContainText('"stageId"');
  await expect(toolGroup).toHaveCount(1);
  await page.screenshot({ path: `artifacts/planning-progress-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Back to all Learning spaces', exact: true }).click();
  await expect(title).toHaveCount(0);
  // Completion updates its own space without navigating away from the space list.
  await expect.poll(async () => (await workspace(page, goal)).route.content, { timeout: 15000 }).not.toBeNull();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Continue learning', exact: true }).first().click();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  await expect(page.getByTestId('route-proposal')).toHaveCount(0);
  const first = await workspace(page, goal);
  expect(first.runs.filter((r: { kind: string }) => r.kind === 'roadmap')).toHaveLength(1);
  expect(first.tasks).toHaveLength(0); // Route completion must not silently generate lessons.
  await page.getByRole('textbox', { name: 'Learning path adjustment idea', exact: true }).fill('Keep the units and adjust toward more boundary practice');
  await page.getByRole('textbox', { name: 'Learning path adjustment idea', exact: true }).press('Enter');
  await expect(page.getByTestId('route-proposal')).toContainText('Boundary practice added after the adjustment', { timeout: 15000 });
  expect((await workspace(page, goal)).route).toEqual(first.route);
  await page.screenshot({ path: `artifacts/planning-adjustment-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Confirm Learning path changes', exact: true }).click();
  await expect(page.getByTestId('route-proposal')).toHaveCount(0);
  expect((await workspace(page, goal)).route.content.note).toBe('Boundary practice added after the adjustment');
});

test('blank rejection ends a round; feedback rejection survives response loss and preserves the applied baseline and unsent input', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `route rejection check ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  const original = await workspace(page, goal);
  const decision = page.getByTestId('route-decision'), preview = page.getByTestId('route-proposal');
  const input = page.getByLabel('Ask Agent', { exact: true });
  await page.getByLabel('Learning path adjustment idea', { exact: true }).fill('Propose supplement proposal A');
  await page.getByLabel('Learning path adjustment idea', { exact: true }).press('Enter');
  await input.fill('Draft kept writing after choosing');
  await expect(preview).toContainText('Unaccepted supplement A');
  await expect(input).toHaveCount(0);
  await decision.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(decision).toContainText('another proposal will not be generated automatically');
  await decision.getByRole('button', { name: 'Confirm rejection', exact: true }).click();
  await expect(decision).toHaveCount(0);
  await expect(input).toHaveValue('Draft kept writing after choosing');
  const rejected = await workspace(page, goal);
  expect(rejected.route).toEqual(original.route);
  expect(rejected.runs.filter((run: { kind: string }) => run.kind === 'roadmap')).toHaveLength(2);
  expect(rejected.proposals.at(-1).state).toBe('rejected');
  await input.fill('Propose another supplement proposal A');
  await input.press('Enter');
  await input.fill('Independent unsent input');
  await expect(preview).toContainText('Unaccepted supplement A');
  const aId = await preview.getAttribute('data-proposal-id');
  const feedback = 'Refine from the original route - input boundaries, do not add supplement A';
  await decision.getByRole('button', { name: 'Reject', exact: true }).click();
  await decision.getByLabel('Revision feedback (optional)').fill(feedback);
  await expect(decision).toContainText('propose new changes from the currently applied Learning path');
  await page.screenshot({ path: `artifacts/route-feedback-rejection-${info.project.name}.png`, animations: 'disabled' });
  let dropped = false;
  const keys: string[] = [];
  await page.route(`**/proposals/${aId}/reject`, async (route) => {
    keys.push(route.request().headers()['idempotency-key']!);
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await decision.getByRole('button', { name: 'Confirm rejection', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(preview).not.toHaveAttribute('data-proposal-id', aId!);
  await expect(preview).toContainText('Argument input and boundary checks');
  await expect(preview).not.toContainText('Unaccepted supplement A');
  await expect(input).toHaveCount(0);
  const pending = await workspace(page, goal), bId = await preview.getAttribute('data-proposal-id');
  expect(keys).toHaveLength(2); expect(new Set(keys).size).toBe(1);
  expect(pending.route).toEqual(original.route);
  expect(pending.runs.filter((run: { kind: string }) => run.kind === 'roadmap')).toHaveLength(4);
  expect(pending.proposals.filter((proposal: { state: string }) => proposal.state === 'pending')).toHaveLength(1);
  expect(pending.proposals.find((proposal: { id: string }) => proposal.id === aId).feedback).toBe(feedback);
  expect(pending.proposals.at(-1).content.stages[0].units.map((unit: { id: string }) => unit.id)).toEqual(original.route.content.stages[0].units.map((unit: { id: string }) => unit.id));
  await page.screenshot({ path: `artifacts/route-feedback-revised-${info.project.name}.png`, animations: 'disabled' });

  let release!: () => void, received!: () => void, heldOnce = false;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const captured = new Promise<void>((resolve) => { received = resolve; });
  await page.route(`**/api/spaces/${original.id}`, async (route) => {
    if (!heldOnce) {
      heldOnce = true; const response = await route.fetch(); received(); await held; await route.fulfill({ response });
    } else await route.continue();
  });
  try {
    // Capture pending B, apply it, then deliver that older read last.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await captured;
    await decision.getByRole('button', { name: 'Confirm Learning path changes', exact: true }).click();
    await expect(decision).toHaveCount(0);
    await expect(input).toHaveValue('Independent unsent input');
    const staleDelivered = page.waitForResponse((response) => response.url().endsWith(`/api/spaces/${original.id}`) && response.ok());
    release(); await staleDelivered;
    // The old snapshot includes the same units, so dependent reads can finish
    // normally. Observe its completed render, not just the successful decision.
    await page.waitForTimeout(500);
    await expect(decision).toHaveCount(0);
    await expect(page.getByRole('main').getByText('Argument input and boundary checks', { exact: true }).first()).toBeVisible();
    await expect(input).toHaveValue('Independent unsent input');
    const applied = await workspace(page, goal);
    expect(applied.route.revision).toBe(original.route.revision + 1);
    expect(applied.proposals.find((proposal: { id: string }) => proposal.id === bId).state).toBe('applied');
    expect(applied.tasks).toHaveLength(0);
    await page.screenshot({ path: `artifacts/route-feedback-applied-${info.project.name}.png`, animations: 'disabled' });
  } finally { release(); }
});

test('planning response loss, provider failure and cancellation remain recoverable without repeating confirmation', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `planning error recovery ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('PLAN-FAIL-ONCE PLAN-SLOW');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Confirm & plan', exact: true })).toBeEnabled();
  let dropped = false, failedRefresh = false, confirmations = 0;
  await page.route('**/plan', async (route) => {
    confirmations++;
    if (!dropped) { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  const spaceId = new URL(page.url()).searchParams.get('space');
  await page.route(`**/api/spaces/${spaceId}`, async (route) => {
    if (!failedRefresh) { failedRefresh = true; await route.abort(); } else await route.continue();
  });
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  // A lost receipt leaves intake visible until the confirmation is known.
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toHaveCount(0);
  await expect(page.locator('#req-title')).toHaveText('Learning requirements');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => failedRefresh).toBe(true);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Retry planning', exact: true })).toBeVisible({ timeout: 15000 });
  expect(confirmations).toBe(2); // The successful confirmation is not resubmitted after a failed read.
  const failed = await workspace(page, goal);
  expect(failed.runs.filter((r: { kind: string }) => r.kind === 'roadmap')).toHaveLength(1);
  expect(failed.route.content).toBeNull();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toBeVisible();
  await page.screenshot({ path: `artifacts/planning-failed-${info.project.name}.png`, animations: 'disabled' });
  await page.getByRole('button', { name: 'Back to requirements', exact: true }).click();
  await page.getByRole('button', { name: 'View planning progress', exact: true }).click();
  await page.getByRole('button', { name: 'Retry planning', exact: true }).click();
  await page.getByRole('button', { name: 'Stop planning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Learning path planning stopped', exact: true })).toBeVisible();
  let reads = 0, captured = false, delivered = false, release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(`**/api/spaces/${spaceId}`, async (route) => {
    // The first read boots the page; delay the interrupted run's subsequent refresh.
    if (++reads !== 2) return route.continue();
    const response = await route.fetch(); captured = true;
    await held; await route.fulfill({ response }); delivered = true;
  });
  try {
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Learning path planning stopped', exact: true })).toBeVisible();
    await expect.poll(() => captured).toBe(true);
    expect((await workspace(page, goal)).route.content).toBeNull();
    await page.getByRole('button', { name: 'Retry planning', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Stop planning', exact: true })).toBeVisible();
    release();
    await expect.poll(() => delivered).toBe(true);
    await expect(page.getByRole('button', { name: 'Stop planning', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Learning path planning stopped', exact: true })).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible({ timeout: 15000 });
  const completed = await workspace(page, goal);
  expect(completed.runs.filter((r: { kind: string }) => r.kind === 'roadmap')).toHaveLength(3);
  expect(completed.requirement.revision).toBe(failed.requirement.revision);
  expect(completed.route.revision).toBe(1);
});

test('AI Elements renders ordered reasoning, tools and Markdown after stream replay', async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await create(page, `reasoning check ${info.project.name}`);
  const reasoning = page.getByTestId('reasoning');
  await reasoning.first().getByRole('button').click();
  await expect(reasoning.first()).toContainText('Check the existing background first.');
  await page.screenshot({ path: `artifacts/ai-reasoning-stream-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Learning suggestions', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await expect(reasoning).toHaveCount(2);
  const sequence = await page.getByTestId('run-content').locator(':scope > *').evaluateAll((elements) => elements.map((el) => (el as HTMLElement).dataset.testid ?? 'text'));
  expect(sequence).toEqual(['reasoning', 'text', 'tool-call-group', 'reasoning', 'text']);
  await reasoning.first().getByRole('button').click();
  await expect(reasoning.first()).toContainText('Check the existing background first. Then separate goals from time. Finally organize the requirements.');
  await reasoning.last().getByRole('button').click();
  await expect(reasoning.last()).toContainText('The tool returned. Check the study time and goals.');
  await expect(page.getByTestId('run-content').getByRole('table')).toContainText('Twice a week');
  await expect(page.getByText('I will organize the goal first.', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Open in IDE', exact: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Tool calls', exact: true }).click();
  await page.getByRole('button', { name: /submit_requirement_draft.*Succeeded/ }).click();
  await expect(page.getByTestId('tool-call').locator('pre')).toContainText('Already knows the basics of variables');
  await expect(page.getByTestId('tool-call').locator('pre')).toContainText('"question": "Schedule?"');
  await expect(page.getByTestId('tool-call').locator('pre')).toContainText('"answer": "Twice a week"');
  await expect(page.getByTestId('tool-call').getByText('Arguments', { exact: true })).toHaveCount(0);
  await page.getByTestId('tool-call').screenshot({ path: `artifacts/tool-arguments-${info.project.name}.png`, animations: 'disabled' });
  await expect(page.locator('button button')).toHaveCount(0);
  const snapshots = await page.evaluate(async () => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token }, space = new URL(location.href).searchParams.get('space');
    const work = await (await fetch(`/api/spaces/${space}`, { headers })).json();
    const session = await (await fetch(`/api/spaces/${space}/sessions/${work.sessions[0].id}`, { headers })).text();
    return session;
  });
  expect(snapshots).not.toContain('PRIVATE-SIGNATURE');
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.screenshot({ path: `artifacts/ai-reasoning-complete-${info.project.name}.png`, animations: 'disabled' });
  await send(page, 'Review the learning requirements once more');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const groups = page.getByTestId('tool-call-group');
  await expect(groups).toHaveCount(2);
  await expect(groups.first().getByTestId('tool-call-count')).toHaveText('1 call');
  await expect(groups.last().getByTestId('tool-call-count')).toHaveText('1 call');
  await expect(groups.last().getByRole('button', { name: 'Tool calls', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'Open in IDE', exact: true }).click();
  await expect(page.getByLabel('Edit agent_example.py', { exact: true })).toHaveText('print("hello")', { useInnerText: true });
  await expect(page.getByRole('region', { name: 'IDE and terminal', exact: true }).getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  const code = await page.evaluate(async () => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const space = new URL(location.href).searchParams.get('space');
    const response = await fetch(`/api/spaces/${space}/project/file?path=agent_example.py`, { headers: { 'X-RMHTC-Token': token } });
    return response.json();
  });
  expect(code.content).toBe('print("hello")');
  expect(errors).toEqual([]);
});

test('prompts queue FIFO during a run and resume their separate replies after reload', async ({ page }, info) => {
  test.setTimeout(45000);
  const labels = { reply: 'Reply to Agent', region: 'Queued messages', enqueue: 'Add to queue', stop: 'Stop', context: 'View context usage', input: 'Input (excluding cache)', output: 'Output' };
  const goal = `slow queue ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  const input = page.getByLabel(labels.reply, { exact: true });
  const queue = page.getByRole('region', { name: labels.region, exact: true });
  await input.fill('slow follow-up: explain the input first');
  await input.press('Enter');
  await expect(queue.getByRole('listitem')).toHaveCount(1);
  await expect(queue.getByRole('status')).toHaveText('Queued · 1');
  await expect(input).toHaveValue('');
  await input.fill('Follow-up: then compare boundaries');
  await page.getByRole('button', { name: labels.enqueue, exact: true }).click();
  await expect(queue.getByRole('listitem')).toHaveCount(2);
  await expect(queue.getByRole('status')).toHaveText('Queued · 2');
  await input.fill('The next message still being edited');
  await expect(page.getByRole('button', { name: labels.stop, exact: true })).toBeEnabled();
  await page.screenshot({ path: `artifacts/prompt-queue-running-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(input).toHaveValue('');
  await expect(queue).toContainText('Follow-up: then compare boundaries');
  await expect(page.locator('.is-user').filter({ hasText: 'slow follow-up: explain the input first' })).toHaveCount(1, { timeout: 15000 });
  await expect(queue).not.toContainText('slow follow-up: explain the input first');
  await expect(page.getByRole('button', { name: labels.stop, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: labels.stop, exact: true })).toHaveCount(0, { timeout: 20000 });
  await expect(queue).toHaveCount(0);
  await expect(page.locator('.is-user').filter({ hasText: 'Follow-up: then compare boundaries' })).toHaveCount(1);
  await expect(page.locator('.is-assistant')).toHaveCount(3);
  expect((await workspace(page, goal)).runs).toHaveLength(1);
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await expect(page.locator('.is-assistant')).toHaveCount(3);
    await expect(queue).toHaveCount(0);
    await page.getByRole('button', { name: labels.context, exact: true }).click();
    const context = page.locator('[data-slot="context-content"]');
    // Four provider requests report 11 input and 7 output tokens apiece.
    await expect(context.getByText(labels.input, { exact: true }).locator('..')).toContainText('44');
    await expect(context.getByText(labels.output, { exact: true }).locator('..')).toContainText('28');
    await page.keyboard.press('Escape');
    await page.mouse.move(0, 0);
  }
  await page.screenshot({ path: `artifacts/prompt-queue-idle-${info.project.name}.png`, animations: 'disabled' });
});

test('tutor queues survive stop and withdrawal restores the reference without overwriting newer input', async ({ page }, info) => {
  test.setTimeout(45000);
  const goal = `queue withdrawal ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const agent = page.getByRole('complementary', { name: 'Agent', exact: true });
  const input = page.getByLabel('Ask Agent', { exact: true });
  const queue = agent.getByRole('region', { name: 'Queued messages', exact: true });
  await input.fill('slow explanation of arguments');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  const passage = page.locator('.lesson-prose p').first();
  await passage.evaluate((element) => {
    const range = document.createRange(); range.selectNodeContents(element);
    window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
    element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.getByRole('button', { name: 'Ask Agent', exact: true }).click();
  await input.fill('Add an example for this passage');
  await input.press('Enter');
  await expect(queue.getByRole('listitem')).toHaveCount(1);
  await expect(agent.getByRole('button', { name: 'Remove quote', exact: true })).toHaveCount(0);
  await input.fill('A question I also want to add');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(queue).toContainText('Paused');
  await expect(input).toHaveValue('A question I also want to add');
  await page.reload();
  await expect(queue).toContainText('Add an example for this passage');
  await expect(queue).toContainText('Paused');
  await expect(queue).toContainText('Quote: Arguments and input · Lesson');
  await page.screenshot({ path: `artifacts/prompt-queue-paused-${info.project.name}.png`, animations: 'disabled' });
  await input.fill('Draft kept while opening settings');
  await page.getByRole('button', { name: 'Application settings', exact: true }).click();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(queue.getByRole('status')).toHaveText('Queued · 1 · Paused');
  await expect(queue).toContainText('Quote: Arguments and input · Lesson');
  await expect(queue).toContainText('Add an example for this passage');
  await expect(queue.getByRole('button', { name: 'Retrieve queued message 1', exact: true })).toHaveAttribute('title', 'Move back to input');
  await expect(page.getByLabel('Ask Agent', { exact: true })).toHaveValue('Draft kept while opening settings');
  await agent.screenshot({ path: `artifacts/prompt-queue-paused-en-${info.project.name}.png`, animations: 'disabled' });
  await input.fill('slow explanation of another round');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(queue).toContainText('Paused');
  await input.fill('Another round waiting to be sent');
  await input.press('Enter');
  await expect(queue.getByRole('listitem')).toHaveCount(2);
  await expect(queue.getByRole('listitem').first()).toContainText('Paused');
  await expect(queue.getByRole('listitem').last()).not.toContainText('Paused');
  await page.screenshot({ path: `artifacts/prompt-queue-mixed-${info.project.name}.png`, animations: 'disabled' });
  await input.fill('New question being written after refresh');
  await queue.getByRole('button', { name: 'Retrieve queued message 1', exact: true }).click();
  await expect(input).toHaveValue('Add an example for this passage\n\nNew question being written after refresh');
  await expect(agent.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
  await expect(queue.getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(queue).toContainText('Paused');
  await queue.getByRole('button', { name: 'Retrieve queued message 1', exact: true }).click();
  await expect(input).toHaveValue('Another round waiting to be sent\n\nAdd an example for this passage\n\nNew question being written after refresh');
  await expect(queue).toHaveCount(0);
});

test('a failed queued reply keeps later prompts paused and clears its error only after a successful retry', async ({ page }, info) => {
  test.setTimeout(45000);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 1100, height: 760 });
  await create(page, `Queued failure ${info.project.name}`);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const agent = page.getByRole('complementary', { name: 'Agent', exact: true });
  const input = page.getByLabel('Ask Agent', { exact: true });
  await input.fill('slow initial reply');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await input.fill('failing follow-up reply');
  await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
  await input.fill('Keep this prompt paused');
  await page.getByRole('button', { name: 'Add to queue', exact: true }).click();
  const failure = agent.getByRole('alert');
  const message = failure.getByText('The model response did not complete normally. Generated artifacts were not saved.', { exact: true });
  const retry = failure.getByRole('button', { name: 'Retry first question', exact: true });
  await expect(retry).toBeVisible({ timeout: 15000 });
  const titleBox = (await message.boundingBox())!, buttonBox = (await retry.boundingBox())!;
  expect(titleBox.x < buttonBox.x + buttonBox.width && titleBox.x + titleBox.width > buttonBox.x
    && titleBox.y < buttonBox.y + buttonBox.height && titleBox.y + titleBox.height > buttonBox.y).toBe(false);
  const queue = agent.getByRole('region', { name: 'Queued messages', exact: true });
  await expect(queue).toContainText('Queued · 1 · Paused');
  await expect(agent.locator('.is-assistant').first()).not.toContainText('Retry first question');
  await agent.screenshot({ path: `artifacts/prompt-queue-segment-error-en-${info.project.name}.png`, animations: 'disabled' });
  const response = page.waitForResponse((response) => response.request().method() === 'POST' && /\/runs\/.+\/retry$/.test(new URL(response.url()).pathname));
  await retry.click();
  expect((await response).ok()).toBe(true);
  await expect(queue).toContainText('Keep this prompt paused');
  await expect(queue).toContainText('Paused');
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  await expect(message).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: 15000 });
  await expect(failure).toHaveCount(0);
  await page.reload();
  await expect(queue).toContainText('Keep this prompt paused');
  await expect(queue).toContainText('Paused');
  await expect(input).toBeEnabled();
  await expect(failure).toHaveCount(0);
  await agent.screenshot({ path: `artifacts/prompt-queue-retry-recovered-en-${info.project.name}.png`, animations: 'disabled' });
});

test('reasoning cancellation retains partial thought and new input; IME does not submit', async ({ page }, info) => {
  await create(page, `reasoning check stop ${info.project.name}`);
  await page.getByTestId('reasoning').getByRole('button').click();
  await expect(page.getByTestId('reasoning')).toContainText('Check the existing background first.');
  const input = page.getByLabel('Reply to Agent', { exact: true });
  await input.fill('Next unsent input');
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByText('Generation stopped', { exact: false })).toBeVisible();
  await expect(input).toHaveValue('Next unsent input');
  await expect(page.getByRole('button', { name: 'Thinking interrupted', exact: true })).toBeVisible();
  let sends = 0;
  page.on('request', (request) => { if (request.method() === 'POST' && /\/runs$/.test(new URL(request.url()).pathname)) sends++; });
  await input.dispatchEvent('compositionstart');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 });
  await input.dispatchEvent('compositionend');
  await input.press('Shift+Enter');
  await expect(input).toHaveValue('Next unsent input\n');
  expect(sends).toBe(0);
  await page.screenshot({ path: `artifacts/ai-reasoning-stopped-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(input).toHaveValue('');
  await page.getByRole('button', { name: 'Thinking interrupted', exact: true }).click();
  await expect(page.getByTestId('reasoning')).toContainText('Check the existing background first.');
  await expect(page.getByTestId('tool-call')).toHaveCount(0);
});

test('fullscreen tutor keeps reasoning, Markdown and the composer inside the dark Agent panel', async ({ page }, info) => {
  await create(page, `dark tutoring ${info.project.name}`);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByLabel('Ask Agent', { exact: true }).fill('reasoning check: keep practicing');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Adopt conclusion', exact: true })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  const agent = page.getByRole('complementary', { name: 'Agent', exact: true });
  await expect(agent.getByTestId('reasoning')).toHaveCount(2);
  await agent.getByTestId('reasoning').first().getByRole('button').click();
  await expect(agent.getByTestId('reasoning').first()).toContainText('Check the existing background first.');
  await expect(agent.getByRole('table')).toContainText('Twice a week');
  await expect(agent.getByRole('button', { name: 'Open in IDE', exact: true })).toHaveCount(1);
  await agent.getByRole('button', { name: 'Tool calls', exact: true }).click();
  const tool = agent.getByTestId('tool-call');
  await tool.getByRole('button').click();
  await expect(tool.locator('pre')).toContainText('Keep practicing based on your existing background.');
  await tool.screenshot({ path: `artifacts/tool-arguments-dark-${info.project.name}.png`, animations: 'disabled' });
  const composer = await agent.getByLabel('Ask Agent', { exact: true }).boundingBox();
  const panel = (await agent.boundingBox())!;
  expect(panel.width).toBe(384);
  expect(composer!.x).toBeGreaterThanOrEqual(panel.x);
  expect(composer!.x + composer!.width).toBeLessThanOrEqual(panel.x + panel.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: `artifacts/ai-reasoning-dark-${info.project.name}.png`, animations: 'disabled' });
  await agent.getByRole('button', { name: 'View context usage', exact: true }).click();
  const context = page.locator('[data-slot="context-content"]');
  await expect(context).toHaveClass(/dark/);
  await expect(context).toContainText('Usage for this run · Includes compaction requests');
  await contextShot(page, 'dark', info.project.name);
});

test('planning shows real phases without counters, idle warnings or skeletons; failure survives reload', async ({ page }, info) => {
  test.setTimeout(45000);
  await page.clock.install();
  const goal = `Learning path ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('PLAN-STREAM-ERROR');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  const group = page.getByTestId('tool-call-group');
  await expect(group).toContainText('1 call');
  await expect(group).toContainText('0 succeeded');
  await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
  const tool = page.getByTestId('tool-call');
  await expect(tool.getByText('Preparing', { exact: true })).toBeVisible();
  await tool.getByRole('button').click();
  await expect(tool.getByText('submit_route', { exact: true })).toBeVisible();
  await expect(tool.locator('pre')).toContainText('Tool basics: arguments, errors and output');
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await expect(page.getByText('Thinking…', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Generate Learning path content', { exact: true })).toBeVisible();
  await expect(page.getByText('Generate Learning path content', { exact: true }).locator('../..')).toHaveClass(/text-foreground/);
  await expect(page.getByText('Validate Learning path structure', { exact: true }).locator('../..')).toHaveClass(/text-muted-foreground\/50/);
  await expect(tool.getByText('Running', { exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/planning-clean-detail-${info.project.name}.png`, animations: 'disabled' });
  const resumed: number[] = [];
  page.on('request', (r) => { if (r.url().includes('/stream?after=')) resumed.push(Number(new URL(r.url()).searchParams.get('after'))); });
  await page.reload();
  await expect(group).toContainText('1 call');
  await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
  await expect(tool.getByText('Preparing', { exact: true })).toBeVisible();
  await tool.getByRole('button').click();
  await expect(tool.locator('pre')).toContainText('Tool basics: arguments, errors and output');
  await expect.poll(() => resumed.some((cursor) => cursor > 500)).toBe(true);
  await expect(page.getByText('Thinking…', { exact: true })).toHaveCount(0);
  await page.clock.fastForward(31_000);
  await expect(tool.getByText('Preparing', { exact: true })).toBeVisible();
  await expect(page.getByTestId('run-inactivity')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/event connection was interrupted|Please reconnect/);
  await expect(page.locator('[data-slot="skeleton"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Stop planning', exact: true })).toBeEnabled();
  await page.screenshot({ path: `artifacts/planning-clean-${info.project.name}.png`, animations: 'disabled' });
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toBeVisible({ timeout: 20000 });
  await expect(group.getByTestId('tool-call-issues')).toContainText('1 interrupted');
  await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
  await expect(tool.getByText('Interrupted', { exact: true })).toBeVisible();
  await expect(page.getByTestId('run-inactivity')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry planning', exact: true })).toBeEnabled();
  const failed = await workspace(page, goal);
  expect(failed.route.content).toBeNull();
  expect(failed.requirement.confirmed).toBe(true);
  expect(failed.runs.filter((r: { kind: string }) => r.kind === 'roadmap')).toHaveLength(1);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toBeVisible();
  await expect(group.getByTestId('tool-call-issues')).toContainText('1 interrupted');
  await group.getByRole('button', { name: 'Tool calls', exact: true }).click();
  await expect(tool.getByText('Interrupted', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('The model response did not complete normally');
  expect(await page.locator('body').innerText()).not.toContain('PRIVATE-');
  await page.screenshot({ path: `artifacts/planning-clean-failed-${info.project.name}.png`, animations: 'disabled' });
});

test('a silent event connection recovers the terminal state by polling every durable event page', async ({ page }, info) => {
  test.setTimeout(45000);
  await page.clock.install();
  const goal = `disconnect recovery ${info.project.name}`;
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('PLAN-STREAM-ERROR');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // Keep the client polling timer frozen while the real server finishes the run.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  // Simulate an intermediary holding SSE open forever, while normal HTTP works.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => String(input).includes('/stream?after=')
      ? new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(': connection opened\n\n'));
        init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')), { once: true });
      } }), { headers: { 'Content-Type': 'text/event-stream' } })
      : original(input, init);
  });
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await expect.poll(async () => (await workspace(page, goal)).runs.find((r: { kind: string }) => r.kind === 'roadmap')?.state, { timeout: 20000 }).toBe('failed');
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toHaveCount(0);
  const cursors: number[] = [];
  page.on('request', (r) => { if (r.url().includes('/events?after=')) cursors.push(Number(new URL(r.url()).searchParams.get('after'))); });
  await page.clock.fastForward(20_001);
  await expect(page.getByRole('heading', { name: 'Learning path planning incomplete', exact: true })).toBeVisible();
  // The initial session already contains pending/running events. Do not rewind
  // them to zero; each full page must advance its supplied cursor by 500.
  expect(cursors).toHaveLength(2);
  expect([1, 2]).toContain(cursors[0]);
  expect(cursors[1]).toBe(cursors[0]! + 500);
  await expect(page.locator('body')).not.toContainText(/event connection was interrupted|Please reconnect/);
  await expect(page.getByTestId('tool-call-issues')).toContainText('1 interrupted');
  await page.getByRole('button', { name: 'Tool calls', exact: true }).click();
  await expect(page.getByTestId('tool-call').getByText('Interrupted', { exact: true })).toBeVisible();
  await page.getByTestId('reasoning').getByRole('button').click();
  await expect(page.getByTestId('reasoning')).toContainText('Check needs.'.repeat(50));
  const saved = await workspace(page, goal);
  expect(saved.route.content).toBeNull();
  expect(saved.runs.filter((r: { kind: string }) => r.kind === 'roadmap')).toHaveLength(1);
});

test('lesson review gates all sessions, rejects from the applied baseline and accepts exactly once despite lost and stale responses', async ({ page }, info) => {
  test.setTimeout(60000);
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  const goal = `lesson review ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  const original = await workspace(page, goal), unitId = original.route.content.stages[0].units[0].id;
  const originalUnit = await readUnit(page, original.id, unitId);
  expect(originalUnit.lesson?.revision).toBe(1); expect(original.lessonProposals).toEqual([]);
  await expect(page.getByRole('region', { name: 'Try it yourself', exact: true }).getByText('First observe', { exact: false })).toBeHidden();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const input = page.getByLabel('Ask Agent', { exact: true }), decision = page.getByTestId('lesson-decision');
  const preview = page.getByTestId('lesson-proposal-preview');
  await input.fill('lesson proposal A: additional notes'); await input.press('Enter');
  await input.fill('Independent unsent input');
  await page.getByRole('region', { name: 'Try it yourself', exact: true }).getByRole('button', { name: 'Ask about this', exact: true }).click();
  await expect(preview).toContainText('Exists only in lesson proposal A');
  await expect(decision.getByTestId('lesson-review')).toHaveCount(0);
  await expect(input).toHaveCount(0);
  await expect(preview.locator('[data-change="removed"]').filter({ hasText: 'Command-line arguments are strings supplied by the caller when the program starts.' })).toHaveCount(1);
  await expect(preview.locator('[data-change="added"]').first()).toContainText('Reading, validating and error messages need separate handling.');
  await expect(preview.getByRole('region', { name: 'Try it yourself', exact: true })).toHaveCount(1);
  await expect(preview.getByText('First observe', { exact: false })).toBeVisible();
  await expect(preview.getByText('Zero arguments give an empty list; two arguments give a list containing two strings.', { exact: true })).toBeVisible();
  expect(await preview.getByRole('button', { name: 'Open in IDE', exact: true }).evaluateAll((buttons) => buttons.every((button) => (button as HTMLButtonElement).disabled))).toBe(true);
  await expect(preview.getByRole('button', { name: /^(Body changes|Original lesson|Proposed lesson|Source diff|Show whitespace|Copy original source|Copy proposed source)$/ })).toHaveCount(0);
  await expect(preview.getByRole('heading', { name: 'Where arguments come from', exact: true })).toHaveCount(1);
  await page.screenshot({ path: `artifacts/lesson-diff-${info.project.name}.png`, animations: 'disabled' });
  const toc = preview.getByTestId('lesson-preview-toc');
  await toc.locator('summary').click();
  await toc.getByRole('link', { name: '+ Additional explanation A', exact: true }).click();
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(preview.getByRole('heading', { name: 'Additional explanation A', exact: true })).toBeVisible();
  await expect(preview.getByRole('cell', { name: 'Missing argument', exact: true })).toBeVisible();
  await expect(preview.locator('.katex')).toHaveCount(1);
  const diagram = preview.locator('svg').filter({ hasText: 'Validate' });
  await expect(diagram).toBeVisible();
  await diagram.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/lesson-rich-${info.project.name}.png`, animations: 'disabled' });
  await preview.getByRole('region', { name: 'Try it yourself', exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/lesson-exercise-${info.project.name}.png`, animations: 'disabled' });
  await preview.evaluate((element) => { element.scrollTop = 0; });
  await toc.locator('summary').click();
  await page.setViewportSize({ width: 1100, height: 760 });
  await expect(decision.getByTestId('lesson-accept')).toBeInViewport();
  await expect(decision.getByTestId('lesson-reject')).toBeInViewport();
  await preview.evaluate((element) => element.scrollTo({ top: 0, behavior: 'instant' }));
  await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBe(0);
  await page.screenshot({ path: `artifacts/lesson-diff-compact-${info.project.name}.png`, animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await decision.getByTestId('lesson-reject').click();
  await expect(decision).toContainText('another proposal will not be generated automatically');
  await decision.getByTestId('lesson-reject-confirm').click();
  await expect(decision).toHaveCount(0); await expect(input).toHaveValue('Independent unsent input');
  await expect(page.getByRole('button', { name: 'Remove quote', exact: true })).toBeVisible();
  expect((await readUnit(page, original.id, unitId)).lesson).toEqual(originalUnit.lesson);
  await page.getByRole('button', { name: 'Remove quote', exact: true }).click();
  await input.fill('make lesson proposal A again'); await input.press('Enter'); await input.fill('Second independent draft');
  await expect(preview).toContainText('Exists only in lesson proposal A');
  const aId = await preview.getAttribute('data-proposal-id');
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(input).toHaveCount(0); await expect(decision).toHaveAttribute('data-proposal-id', aId!);
  const blocked = await page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token, 'Content-Type': 'application/json' };
    const work = await (await fetch(`/api/spaces/${space}`, { headers })).json();
    const attempts = [
      [`/spaces/${space}/sessions/${work.sessions.find((session: { scope: string }) => session.scope === 'route').id}/runs`, { text: 'Make a second round of proposals in a row', quote: null, draftRevision: 0 }],
      [`/spaces/${space}/units/${unit}/tasks`, { kind: 'lesson', revision: 1 }],
    ] as const;
    return Promise.all(attempts.map(async ([path, body]) => {
      const response = await fetch(`/api${path}`, { method: 'POST', headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() };
    }));
  }, { space: original.id, unit: unitId });
  for (const response of blocked) { expect(response.status).toBe(409); expect(response.body.code).toBe('LESSON_PROPOSAL_PENDING'); }
  await decision.getByTestId('lesson-reject').click();
  const feedback = 'Refine from the applied lesson: keep the explanation and add a three-step exercise';
  await decision.getByTestId('lesson-rejection-feedback').fill(feedback);
  await page.screenshot({ path: `artifacts/lesson-feedback-${info.project.name}.png`, animations: 'disabled' });
  let rejectionDropped = false;
  await page.route(`**/lesson-proposals/${aId}/reject`, async (route) => {
    if (!rejectionDropped) { rejectionDropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await decision.getByTestId('lesson-reject-confirm').click();
  await expect(page.getByRole('alert')).toBeVisible(); await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(preview).toContainText('Step-by-step practice'); await expect(preview).not.toContainText('Exists only in lesson proposal A');
  const bId = await preview.getAttribute('data-proposal-id'), pending = await workspace(page, goal);
  expect(pending.route).toEqual(original.route);
  expect(pending.lessonProposals.filter((proposal: { state: string }) => proposal.state === 'pending')).toHaveLength(1);
  expect(pending.lessonProposals.find((proposal: { id: string }) => proposal.id === aId).feedback).toBe(feedback);
  expect((await readUnit(page, original.id, unitId)).lesson).toEqual(originalUnit.lesson);
  // Rehydrate review in a second tab; do not confuse proposal recovery with
  // persistence of the original tab's deliberately unsaved composer text.
  const restored = await page.context().newPage();
  try {
    await restored.goto(page.url()); await restored.reload();
    await expect(restored.getByTestId('lesson-decision')).toHaveAttribute('data-proposal-id', bId!);
    await expect(restored.getByLabel('Ask Agent', { exact: true })).toHaveCount(0);
  } finally { await restored.close(); }
  await expect(decision.getByTestId('lesson-review')).toHaveCount(0);
  await page.getByRole('button', { name: 'Learning path', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(decision.getByTestId('lesson-review')).toBeVisible();
  await page.screenshot({ path: `artifacts/lesson-review-away-${info.project.name}.png`, animations: 'disabled' });
  const otherUnit = original.route.content.stages[0].units[1];
  await page.locator('li').filter({ has: page.locator('[data-slot="card-title"]').filter({ hasText: otherUnit.title }) })
    .getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(decision.getByTestId('lesson-review')).toBeVisible();
  await decision.getByTestId('lesson-review').click();
  await expect(preview).toContainText('Step-by-step practice');
  await expect(decision.getByTestId('lesson-review')).toHaveCount(0);
  let applyDropped = false;
  const keys: string[] = [];
  await page.route(`**/lesson-proposals/${bId}/apply`, async (route) => {
    keys.push(route.request().headers()['idempotency-key']!);
    if (!applyDropped) { applyDropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  let release!: () => void, captured!: () => void, heldOnce = false;
  const held = new Promise<void>((resolve) => { release = resolve; }), received = new Promise<void>((resolve) => { captured = resolve; });
  await page.route(`**/api/spaces/${original.id}/units/${unitId}`, async (route) => {
    if (!heldOnce) { heldOnce = true; const response = await route.fetch(); captured(); await held; await route.fulfill({ response }); }
    else await route.continue();
  });
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await received;
    await decision.getByTestId('lesson-accept').click();
    await expect(page.getByRole('alert')).toBeVisible();
    // Another read can learn that the lost apply response already committed.
    // Recovering its receipt must not reject this known terminal decision.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(decision).toHaveCount(0); await expect(page.getByRole('heading', { name: 'Arguments and input: step-by-step practice', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    release(); await page.waitForTimeout(500);
    await expect(decision).toHaveCount(0); await expect(input).toHaveValue('Second independent draft');
    const applied = await readUnit(page, original.id, unitId), work = await workspace(page, goal);
    expect(applied.lesson?.revision).toBe(2); expect(applied.lesson?.content).toContain('3. Show an error message for missing arguments.');
    expect(applied.lesson?.content).not.toContain('Exists only in lesson proposal A');
    expect(work.route).toEqual(original.route); expect(work.lessonProposals.find((proposal: { id: string }) => proposal.id === bId).state).toBe('applied');
    expect(keys).toHaveLength(2); expect(new Set(keys).size).toBe(1); expect(errors).toEqual([]);
    await page.screenshot({ path: `artifacts/lesson-applied-${info.project.name}.png`, animations: 'disabled' });
  } finally { release(); }
});

test('lesson review preserves historical passes and answers, permits continuation and reloads voluntary assessment with current sources', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `pure reasoning lesson history ${info.project.name}`;
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  const original = await workspace(page, goal), unit = original.route.content.stages[0].units[0].id;
  await page.getByRole('button', { name: 'Start Unit Assessment', exact: true }).click();
  await page.getByLabel('Your answer', { exact: true }).fill('Arguments are passed in by the caller at startup.');
  await page.getByLabel('Analysis answer', { exact: true }).fill('Zero arguments give an empty list; two arguments give two strings.');
  await page.getByRole('button', { name: 'Save answer draft', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save answer draft', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  await expect(page.getByText('Assessment passed', { exact: true })).toBeVisible({ timeout: 15000 });
  const passed = await readUnit(page, original.id, unit);
  await page.getByRole('button', { name: 'Back to Unit', exact: true }).click();
  if (!await page.getByLabel('Ask Agent', { exact: true }).isVisible()) await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByLabel('Ask Agent', { exact: true }).fill('Refine from the applied lesson: add a three-step exercise');
  await page.getByLabel('Ask Agent', { exact: true }).press('Enter');
  await page.getByTestId('lesson-accept').click();
  await expect(page.getByTestId('lesson-historical-pass')).toContainText('Previous version passed / New version not yet assessed');
  const changed = await readUnit(page, original.id, unit);
  expect(changed.lesson?.revision).toBe(2); expect(changed.draft).toEqual(passed.draft);
  expect(changed.records[0]?.valid).toBe(false); expect(changed.historicalPass?.recordId).toBe(passed.records[0]?.id);
  await page.locator('summary').filter({ hasText: /^Assessment history/ }).click();
  await page.getByRole('complementary', { name: 'Unit materials', exact: true }).getByRole('button', { name: /attempt 1/i }).click();
  await expect(page.getByText('Previous version passed / New version not yet assessed', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Next Unit/ })).toBeEnabled();
  await expect(page.getByTestId('assessment-record-source')).toContainText('Lesson revision 1 · Assessment question revision 1');
  await page.screenshot({ path: `artifacts/lesson-historical-pass-${info.project.name}.png`, animations: 'disabled' });
  await page.reload();
  await expect(page.getByRole('button', { name: /^Next Unit/ })).toBeEnabled();
  await page.getByRole('button', { name: 'Optionally assess new version', exact: true }).click();
  await expect(page.getByLabel('Your answer', { exact: true })).toHaveValue(passed.draft.q1);
  await expect(page.getByRole('button', { name: 'Submit Assessment', exact: true })).toBeEnabled();
  expect((await readUnit(page, original.id, unit)).assessmentSources).toEqual({ requirement: original.requirement.revision, lesson: 2 });
  await page.reload(); await expect(page.getByRole('button', { name: 'Submit Assessment', exact: true })).toBeEnabled();
  await expect(page.getByLabel('Analysis answer', { exact: true })).toHaveValue(passed.draft.q2);
  await page.screenshot({ path: `artifacts/lesson-new-assessment-${info.project.name}.png`, animations: 'disabled' });
});

test('lesson review of independent regeneration keeps the applied document readable until explicit acceptance', async ({ page }, info) => {
  const goal = `lesson regeneration ${info.project.name}`;
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  const work = await workspace(page, goal), unit = work.route.content.stages[0].units[0].id;
  const applied = await readUnit(page, work.id, unit);
  const generated = await page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const response = await fetch(`/api/spaces/${space}/units/${unit}/tasks`, { method: 'POST',
      headers: { 'X-RMHTC-Token': token, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify({ kind: 'lesson', revision: 1 }) });
    return { status: response.status, task: await response.json() };
  }, { space: work.id, unit });
  expect(generated.status).toBe(200);
  expect(generated.task.unitId).toBe(unit);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const preview = page.getByTestId('lesson-proposal-preview');
  await expect(preview).toContainText('Reorganized');
  const proposal = (await workspace(page, goal)).lessonProposals.at(-1);
  expect(proposal.source).toEqual({ kind: 'task', id: generated.task.id });
  expect((await readUnit(page, work.id, unit)).lesson).toEqual(applied.lesson);
  await expect(preview.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await expect(preview.locator('[data-change="unchanged"]').filter({ hasText: 'Command-line arguments are strings supplied by the caller when the program starts.' })).toHaveCount(1);
  await expect(preview.locator('[data-change="added"]').filter({ hasText: 'This regeneration becomes a lesson proposal' })).toHaveCount(1);
  await page.getByTestId('lesson-accept').click();
  await expect(page.getByTestId('lesson-decision')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: `${applied.lesson!.title} (regenerated)`, exact: true })).toBeVisible();
  expect((await readUnit(page, work.id, unit)).lesson?.revision).toBe(2);
  expect((await workspace(page, goal)).route).toEqual(work.route);
});

test('lesson review exposes link and whitespace changes inline without a source view and applies exact candidate bytes', async ({ page }, info) => {
  const goal = `subtle lesson changes ${info.project.name}`;
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const input = page.getByLabel('Ask Agent', { exact: true }), preview = page.getByTestId('lesson-proposal-preview');
  await input.fill('lesson quote baseline'); await input.press('Enter');
  await expect(preview).toContainText('The last paragraph stays unchanged.');
  await page.getByTestId('lesson-accept').click();
  await expect(page.getByTestId('lesson-decision')).toHaveCount(0);
  const original = await workspace(page, goal), unit = original.route.content.stages[0].units[0].id;
  const before = await readUnit(page, original.id, unit);
  expect(before.lesson?.revision).toBe(2);
  await input.fill('subtle lesson edit'); await input.press('Enter');
  const notes = preview.getByTestId('lesson-change-note');
  await expect(notes.filter({ hasText: 'https://docs.example.org/args/v1' })).toHaveCount(1);
  await expect(notes.filter({ hasText: 'https://docs.example.org/args/v2' })).toHaveCount(1);
  await expect(notes.filter({ hasText: 'Markdown / whitespace changes' }).filter({ hasText: '**Preserved**' })).toHaveCount(1);
  await expect(notes.filter({ hasText: 'Markdown / whitespace changes' }).filter({ hasText: '__Preserved__' })).toHaveCount(1);
  const spacing = notes.filter({ hasText: 'Trailing whitespace changed' });
  await expect(spacing).toHaveCount(2);
  const finalLine = spacing.filter({ hasText: '␍↵' });
  await expect(finalLine).toHaveCount(1);
  await expect(preview.getByRole('heading', { name: 'Sources and formatting', exact: true })).toHaveCount(1);
  await expect(preview.getByRole('button', { name: /^(Body changes|Original lesson|Proposed lesson|Source diff)$/ })).toHaveCount(0);
  const proposal = (await workspace(page, goal)).lessonProposals.at(-1);
  expect(proposal.content.content).toContain('The last paragraph stays unchanged.\r\n');
  expect((await readUnit(page, original.id, unit)).lesson).toEqual(before.lesson);
  await notes.filter({ hasText: 'https://docs.example.org/args/v1' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/lesson-inline-details-${info.project.name}.png`, animations: 'disabled' });
  await expect(notes.filter({ hasText: 'Link and image addresses' })).toHaveCount(2);
  await expect(notes.filter({ hasText: 'Markdown / whitespace changes' }).filter({ hasText: '__Preserved__' })).toHaveCount(1);
  await expect(notes.filter({ hasText: 'Trailing whitespace changed' })).toHaveCount(2);
  await expect(preview.getByRole('heading', { name: 'Sources and formatting', exact: true })).toHaveCount(1);
  await notes.filter({ hasText: 'https://docs.example.org/args/v1' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/i18n-lesson-diff-en-${info.project.name}.png`, animations: 'disabled' });
  await finalLine.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/lesson-inline-format-${info.project.name}.png`, animations: 'disabled' });
  await expect(page.getByTestId('lesson-accept')).toBeInViewport();
  await page.getByTestId('lesson-accept').click();
  await expect(page.getByTestId('lesson-decision')).toHaveCount(0);
  const applied = await readUnit(page, original.id, unit);
  expect(applied.lesson?.content).toBe(proposal.content.content);
  expect(applied.lesson?.revision).toBe(3);
});

test('lesson review of title-only edits remains actionable in a readonly fullscreen IDE drawer', async ({ page }, info) => {
  const goal = `lesson title review ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'dark' });
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  const original = await workspace(page, goal), unit = original.route.content.stages[0].units[0].id;
  const before = await readUnit(page, original.id, unit);
  await page.getByRole('button', { name: 'Open in IDE', exact: true }).click();
  const editor = page.getByLabel('Edit args.py', { exact: true }).filter({ visible: true });
  await editor.fill('UNSAVED_BUFFER = 17\n');
  await page.getByRole('button', { name: 'Fullscreen IDE', exact: true }).click();
  if (!await page.getByLabel('Ask Agent', { exact: true }).isVisible()) await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await page.getByLabel('Ask Agent', { exact: true }).fill('Change only the lesson title');
  await page.getByLabel('Ask Agent', { exact: true }).press('Enter');
  await expect(page.getByTestId('lesson-review')).toBeVisible();
  await expect(page.getByTestId('lesson-proposal-preview').filter({ visible: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/lesson-review-ide-closed-${info.project.name}.png`, animations: 'disabled' });
  await page.getByTestId('lesson-review').click();
  const preview = page.getByTestId('lesson-proposal-preview').filter({ visible: true });
  await expect(preview).toHaveAttribute('data-location', 'drawer');
  await expect(page.getByTestId('lesson-review')).toHaveCount(0);
  await expect(preview.getByTestId('lesson-title-before')).toHaveText(before.lesson!.title);
  await expect(preview.getByTestId('lesson-title-after')).toHaveText('Arguments and input: boundaries in detail');
  expect((await workspace(page, goal)).lessonProposals.at(-1).content.content).toBe(before.lesson!.content);
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(preview).toHaveCount(0);
  await expect(page.getByTestId('lesson-review')).toBeVisible();
  await expect(editor).toHaveText('UNSAVED_BUFFER = 17\n', { useInnerText: true });
  await page.getByTestId('lesson-review').click();
  await expect(preview).toHaveAttribute('data-location', 'drawer');
  await expect(page.getByTestId('lesson-review')).toHaveCount(0);
  await expect(page.getByTestId('lesson-accept')).toBeVisible();
  await page.screenshot({ path: `artifacts/lesson-ide-title-${info.project.name}.png`, animations: 'disabled' });
  await page.getByTestId('lesson-accept').click();
  await expect(page.getByTestId('lesson-decision')).toHaveCount(0);
  await expect(editor).toHaveText('UNSAVED_BUFFER = 17\n', { useInnerText: true });
  expect((await readUnit(page, original.id, unit)).lesson?.title).toBe('Arguments and input: boundaries in detail');
});

async function readUnit(page: Page, space: string, unit: string): Promise<UnitDetail> {
  return page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await fetch(`/api/spaces/${space}/units/${unit}`, { headers: { 'X-RMHTC-Token': token } })).json();
  }, { space, unit });
}

async function workspace(page: Page, name: string) {
  return page.evaluate(async (name) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    const headers = { 'X-RMHTC-Token': token };
    const spaces = await (await fetch('/api/spaces', { headers })).json();
    const id = spaces.find((space: { name: string }) => space.name === name).id;
    return (await fetch(`/api/spaces/${id}`, { headers })).json();
  }, name);
}

test('YOLO accepts files, lessons and conclusions without clicks, persists per conversation and restores manual review when disabled', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `YOLO unit conversation ${info.project.name}`;
  const errors: string[] = []; page.on('pageerror', (error) => errors.push(error.message));
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const mode = page.getByRole('switch', { name: 'YOLO mode', exact: true });
  const input = page.getByLabel('Ask Agent', { exact: true });
  const ask = async (text: string) => { await input.fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click(); };
  const last = page.getByTestId('local-action').last();
  await expect(mode).toBeEnabled();
  const original = await workspace(page, goal), unit = original.route.content.stages[0].units[0].id;
  const owner = original.sessions.find((session: { scope: string; unitId: string }) => session.scope === 'unit' && session.unitId === unit);
  await expect(mode).not.toBeChecked();
  await ask('local proposal file');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  await page.screenshot({ path: `artifacts/yolo-off-desktop-${info.project.name}.png`, animations: 'disabled' });
  await input.fill('Then explain the argument boundaries');
  await mode.focus(); await page.keyboard.press('Space');
  await expect(mode).toBeChecked();
  await expect(input).toHaveValue('Then explain the argument boundaries');
  await expect(last.getByRole('status')).toHaveText('Modified');
  const file = page.getByRole('treeitem', { name: 'proposal.sh', exact: true });
  if (!await file.isVisible()) await page.getByRole('button', { name: 'IDE and terminal', exact: true }).click();
  await file.click();
  const editor = page.getByLabel('Edit proposal.sh', { exact: true }).filter({ visible: true });
  await expect(editor).toHaveText('printf "CONFIRMED_47\\n"\n', { useInnerText: true });
  await ask('local proposal file replace');
  await expect(last.getByRole('status')).toHaveText('Modified');
  await expect(editor).toHaveText('# Use the caller input\nprintf "UPDATED_83\\n"\n', { useInnerText: true });
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toHaveCount(0);
  await page.screenshot({ path: `artifacts/yolo-on-desktop-${info.project.name}.png`, animations: 'disabled' });
  await ask('Change only the lesson title');
  await expect.poll(async () => (await readUnit(page, original.id, unit)).lesson?.title).toBe('Arguments and input: boundaries in detail');
  await expect(page.getByTestId('lesson-decision')).toHaveCount(0);
  await ask('Explain the difference between reading and validating arguments');
  await expect(page.getByText('Learning conclusion · Adopted', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Adopt conclusion', exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  if (!await mode.isVisible()) await page.getByRole('button', { name: 'Agent', exact: true }).click();
  await expect(mode).toBeChecked();
  await mode.click(); await expect(mode).not.toBeChecked();
  await ask('lesson proposal A: additional notes');
  const decision = page.getByTestId('lesson-decision');
  await expect(decision.getByTestId('lesson-accept')).toBeEnabled();
  expect((await readUnit(page, original.id, unit)).lesson?.revision).toBe(2);
  await page.screenshot({ path: `artifacts/yolo-lesson-review-desktop-${info.project.name}.png`, animations: 'disabled' });
  await decision.getByRole('switch', { name: 'YOLO mode', exact: true }).click();
  await expect(decision).toHaveCount(0);
  expect((await readUnit(page, original.id, unit)).lesson?.revision).toBe(3);
  await page.getByRole('button', { name: 'New conversation', exact: true }).click();
  await expect(mode).not.toBeChecked();
  await ask('local proposal file');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Switch conversation', exact: true }).click();
  await page.getByRole('menuitem').filter({ hasText: owner.title }).first().click();
  await expect(mode).toBeChecked();
  await expect(last.getByRole('status')).toHaveText('Modified');
  expect(errors).toEqual([]);
});

test('YOLO confirms a ready intake and applies route adjustments, including an already pending approval', async ({ page }, info) => {
  test.setTimeout(60000);
  const goal = `YOLO requirements and route ${info.project.name}`;
  await page.emulateMedia({ colorScheme: 'light' });
  await create(page, goal);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const mode = page.getByRole('switch', { name: 'YOLO mode', exact: true });
  await expect(mode).not.toBeChecked();
  await page.screenshot({ path: `artifacts/yolo-intake-desktop-${info.project.name}.png`, animations: 'disabled' });
  await mode.click();
  await expect(page.getByRole('button', { name: 'Start learning', exact: true })).toBeVisible();
  const initial = await workspace(page, goal);
  expect(initial.requirement.confirmed).toBe(true);
  expect(initial.runs.filter((run: { kind: string }) => run.kind === 'roadmap')).toHaveLength(1);
  await page.getByLabel('Learning path adjustment idea', { exact: true }).fill('Propose supplement proposal A');
  await page.getByLabel('Learning path adjustment idea', { exact: true }).press('Enter');
  const decision = page.getByTestId('route-decision');
  await expect(decision).toBeVisible();
  await expect(mode).not.toBeChecked();
  expect((await workspace(page, goal)).route.content.stages[0].units).toHaveLength(2);
  await page.screenshot({ path: `artifacts/yolo-route-review-desktop-${info.project.name}.png`, animations: 'disabled' });
  await mode.click();
  await expect(decision).toHaveCount(0);
  await expect(mode).toBeChecked();
  expect((await workspace(page, goal)).route.content.stages[0].units).toHaveLength(3);
  const input = page.getByLabel('Ask Agent', { exact: true });
  await input.fill('Refine from the original route - input boundaries');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(async () => (await workspace(page, goal)).route.content.stages[0].units[0].title).toBe('Argument input and boundary checks');
  await expect(decision).toHaveCount(0);
  const saved = await workspace(page, goal);
  expect(saved.proposals).toHaveLength(initial.proposals.length + 2);
  expect(saved.proposals.slice(initial.proposals.length).map((proposal: { state: string }) => proposal.state)).toEqual(['applied', 'applied']);
});

test('file proposals require confirmation, recover pending cards and preserve autosave and retry protections', async ({ page }, info) => {
  test.setTimeout(60000);
  await create(page, `confirm local action ${info.project.name}`);
  await expect(page.locator('td, dd').filter({ hasText: /^Build a command-line tool$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Agent', exact: true }).click();
  const ask = async (text: string) => { await page.getByLabel('Ask Agent', { exact: true }).fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click(); };
  const last = page.getByTestId('local-action').last();
  await ask('local proposal file');
  await expect(last.getByRole('heading')).toHaveText('File change');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  await expect(page.getByRole('treeitem', { name: 'proposal.sh', exact: true })).toHaveCount(0);
  await expect(last.locator('[data-change="added"] code')).toHaveText('printf "CONFIRMED_47\\n"');
  await expect(last.locator('[data-change="removed"]')).toHaveCount(0);
  expect(await last.innerText()).not.toMatch(/working directory|proposal(?!\.sh)|sandbox|permission|KiB|UUID/);
  await last.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/action-file-pending-${info.project.name}.png` });
  await page.reload();
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  await last.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(last).toContainText('Rejected');
  await expect(page.getByRole('treeitem', { name: 'proposal.sh', exact: true })).toHaveCount(0);
  await ask('local proposal file');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  await last.getByRole('button', { name: 'Confirm execution', exact: true }).click();
  await expect(last.getByRole('status')).toHaveText('Modified');
  await page.getByRole('treeitem', { name: 'proposal.sh', exact: true }).click();
  await expect(page.getByLabel('Edit proposal.sh', { exact: true }).filter({ visible: true })).toHaveText('printf "CONFIRMED_47\\n"\n', { useInnerText: true });
  await ask('local proposal file replace');
  await expect(last.locator('[data-change="removed"] code')).toHaveText('printf "CONFIRMED_47\\n"');
  await expect(last.locator('[data-change="added"] code')).toHaveText(['# Use the caller input', 'printf "UPDATED_83\\n"']);
  await expect(last.locator('[data-change]')).toHaveCount(3);
  await expect(last.locator('[data-change="added"]').last().getByText('2', { exact: true })).toBeVisible();
  await expect.poll(() => last.locator('[data-change="added"] code').last().evaluate((el) =>
    new Set([...el.querySelectorAll('span')].map((token) => getComputedStyle(token).color)).size)).toBeGreaterThan(1);
  await last.screenshot({ path: `artifacts/action-file-diff-${info.project.name}.png` });
  await last.getByRole('button', { name: 'Reject', exact: true }).click();
  await expect(last.getByRole('status')).toHaveText('Rejected');
  await ask('local proposal file replace');
  await expect(last.getByRole('heading')).toHaveText('File change');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/project/save', async (route) => { const response = await route.fetch(); await held; await route.fulfill({ response }); });
  await page.getByLabel('Edit proposal.sh', { exact: true }).filter({ visible: true }).fill('new buffer');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeDisabled();
  await expect(last.getByRole('status')).toHaveText('Waiting for autosave');
  await last.screenshot({ path: `artifacts/action-autosaving-${info.project.name}.png` });
  await page.getByLabel('Edit proposal.sh', { exact: true }).filter({ visible: true }).fill('printf "CONFIRMED_47\\n"\n');
  release();
  await expect(page.getByRole('region', { name: 'IDE and terminal', exact: true }).getByRole('status').filter({ hasText: /^Saved$/ })).toBeVisible();
  await page.unroute('**/project/save');
  // Restoring the text does not restore the disk version fenced by the proposal.
  await last.getByRole('button', { name: 'Confirm execution', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'The file has changed' })).toBeVisible();
  await page.reload();
  await expect(last.getByRole('status')).toHaveText('Expired');
  await ask('local proposal file replace');
  await expect(last.getByRole('button', { name: 'Confirm execution', exact: true })).toBeEnabled();
  let dropped = false;
  await page.route('**/actions/*', async (route) => {
    if (!dropped && route.request().method() === 'POST') { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await last.getByRole('button', { name: 'Confirm execution', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(last.getByRole('status')).toHaveText('Modified');
  await page.getByRole('treeitem', { name: 'proposal.sh', exact: true }).click();
  await expect(page.getByLabel('Edit proposal.sh', { exact: true }).filter({ visible: true })).toHaveText('# Use the caller input\nprintf "UPDATED_83\\n"\n', { useInnerText: true });
  await last.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/action-file-result-${info.project.name}.png` });
  const visible = await page.getByRole('log', { name: 'Agent conversation', exact: true }).innerText();
  expect(visible).not.toMatch(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|working directory|local action |cancellation or interruption does not mean/);
});

test('real code assessment shows errors and cancellation, fixes output and keeps newer drafts separate', async ({ page }, info) => {
  test.setTimeout(90000);
  const name = `real code assessment ${info.project.name}`;
  await create(page, name);
  await expect(page.locator('td, dd').filter({ hasText: /^real code assessment$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Confirm & plan', exact: true }).click();
  await page.getByRole('button', { name: 'Start learning', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Where arguments come from', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start Unit Assessment', exact: true }).click();
  const code = page.getByLabel('Edit Code answer', { exact: true }), result = page.getByTestId('code-execution');
  await expect(page.getByText(/This is not a sandbox: code has the service account’s permissions/)).toBeVisible();
  await page.getByText('View execution commands and public tests', { exact: true }).click();
  await expect(page.getByText("$ node answer.js 'red' 'blue'", { exact: false })).toBeVisible();
  await page.getByLabel('Your answer', { exact: true }).fill('Arguments are provided by the caller of the program');
  await code.fill('syntax error !');
  let dropped = false;
  await page.route('**/units/*/executions', async (route) => {
    if (!dropped && route.request().method() === 'POST') { dropped = true; await route.fetch(); await route.abort(); } else await route.continue();
  });
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(result).toContainText('The program encountered an error before the run checks for this question were complete.');
  await expect(result.locator('pre:visible')).toHaveCount(0);
  await result.getByText('Run details (commands and full output)', { exact: true }).click();
  await expect(result.getByLabel('Fixed code for this run', { exact: true })).toHaveText('syntax error !');
  const stderr = result.locator('pre').filter({ hasText: 'SyntaxError' }).first();
  await expect(stderr).toContainText('SyntaxError');
  await expect.poll(() => stderr.evaluate((e) => e.scrollHeight > e.clientHeight)).toBe(true);
  await stderr.evaluate((e) => { e.scrollTop = e.scrollHeight; });
  await expect.poll(() => stderr.evaluate((e) => e.scrollTop)).toBeGreaterThan(0);
  await stderr.evaluate((e) => { e.scrollTop = 0; });
  await page.setViewportSize({ width: 1440, height: 1400 });
  await result.scrollIntoViewIfNeeded();
  await result.screenshot({ path: `artifacts/code-error-${info.project.name}.png` });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await code.fill('while(true) {}');
  let staleListDelivered = false;
  await page.route('**/units/*/executions', async (route) => {
    if (!staleListDelivered && route.request().method() === 'GET') {
      const response = await route.fetch(), list = await response.json();
      if (list.at(-1)?.state === 'running') {
        // Simulate a list captured before this execution and delivered late.
        await route.fulfill({ response, json: list.slice(0, -1) }); staleListDelivered = true; return;
      }
      await route.fulfill({ response }); return;
    }
    await route.continue();
  });
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect.poll(() => staleListDelivered).toBe(true);
  await page.waitForTimeout(200); // Allow the stale business refresh to render.
  await expect(result).toContainText('Checking your code');
  await expect(result.locator('details')).not.toHaveAttribute('open');
  await page.getByRole('button', { name: 'Stop code execution', exact: true }).click();
  await expect(result).toContainText('This run stopped before the code checks were complete.');
  await expect(result).toContainText('will not automatically rerun it');
  await result.screenshot({ path: `artifacts/feedback-cancel-${info.project.name}.png` });
  const correct = 'console.log(process.argv.slice(2).length)';
  await code.fill('process.stdout.write("2 ")');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(result.locator('li').first()).toContainText('Required output: 2');
  await expect(result.locator('li').first()).toContainText('Actual output: "2 "');
  await expect(result.locator('pre').first()).toBeHidden();
  await code.fill('console.log(2)');
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  await expect(page.getByText('Running and evaluating a fixed submission. You can keep editing a new draft.', { exact: true })).toBeVisible();
  await code.fill(correct);
  await page.getByRole('button', { name: 'Save answer draft', exact: true }).click();
  await expect(page.getByText('Some parts still need changes', { exact: true })).toBeVisible({ timeout: 15000 });
  const noArgs = result.locator('li').filter({ hasText: 'No arguments' });
  await expect(noArgs).toContainText('Required output: 0');
  await expect(noArgs).toContainText('Actual output: 2');
  await expect(result.locator('pre').first()).toBeHidden();
  await expect(page.getByText('What you did well', { exact: true })).toHaveCount(0);
  await expect(page.getByText('This submission meets the question requirements.', { exact: true })).toHaveCount(0);
  expect(await page.getByRole('main').innerText()).not.toMatch(/SHA-256|execution ID|succeeded|exit code/);
  await page.getByRole('button', { name: 'View my answers', exact: true }).click();
  await expect(page.getByText('console.log(2)', { exact: true }).filter({ visible: true })).toBeVisible();
  await page.getByRole('button', { name: 'Take Assessment again', exact: true }).click();
  await expect(code).toHaveText(correct, { useInnerText: true });
  await page.getByRole('button', { name: 'Submit Assessment', exact: true }).click();
  await expect(page.getByText('Running and evaluating a fixed submission. You can keep editing a new draft.', { exact: true })).toBeVisible();
  await code.fill('// Third new draft, not part of the submitted code');
  await page.getByRole('button', { name: 'Save answer draft', exact: true }).click();
  await expect(page.getByText('Assessment passed', { exact: true })).toBeVisible({ timeout: 15000 });
  await expect(result).toContainText('2 run checks');
  await expect(result.locator('li').first()).toContainText('Output: 2 — matches the question’s requirements.');
  await expect(result.locator('li').last()).toContainText('Output: 0 — matches the question’s requirements.');
  await expect(page.getByText('What to change next', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Not covered in this attempt', { exact: true })).toHaveCount(0);
  expect(await page.getByRole('main').innerText()).not.toMatch(/SHA-256|execution ID|succeeded|exit code|boundary input still needs to be verified/);
  await result.getByText('Run details (commands and full output)', { exact: true }).click();
  await expect(result.getByLabel('Fixed code for this run', { exact: true })).toHaveText(correct);
  await expect(result.locator('pre').filter({ hasText: "$ node answer.js 'red' 'blue'" })).toContainText('Standard output:\n2\n');
  await result.getByText('Run details (commands and full output)', { exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1400 });
  await page.getByText('Assessment passed', { exact: true }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `artifacts/code-verified-${info.project.name}.png` });
  const saved = await workspace(page, name), unit = saved.route.content.stages[0].units[0].id;
  const evidence = await page.evaluate(async ({ space, unit }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await fetch(`/api/spaces/${space}/units/${unit}/executions`, { headers: { 'X-RMHTC-Token': token } })).json();
  }, { space: saved.id, unit });
  expect(evidence).toHaveLength(5); // Lost-response retry did not rerun the first program.
  expect(evidence.at(-1).code).toBe(correct);
  expect(evidence.at(-1).results.map((r: { result: { stdout: string } }) => r.result.stdout)).toEqual(['2\n', '0\n']);
  await page.getByRole('button', { name: 'Back to Unit', exact: true }).click();
  await page.getByRole('button', { name: 'Continue Assessment', exact: true }).click();
  await expect(code).toHaveText('// Third new draft, not part of the submitted code', { useInnerText: true });
  await expect(page.getByText('The output below is from an earlier fixed code snapshot. Your current draft has not been run.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(code).toHaveText('// Third new draft, not part of the submitted code', { useInnerText: true });
  await expect(page.getByText(/This is not a sandbox: code has the service account’s permissions/)).toBeVisible();
});

test('context usage hydrates, updates through SSE and resists stale refreshes without treating unknown as zero', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const context: AgentContext = { modelId: 'context-fixture', provider: 'synthetic', contextWindow: 65_536, tokens: 32_768, phase: 'ready',
    usage: { input: 12_345, output: 567, cacheRead: 89, cacheWrite: 10, cost: 0.0234 } };
  const runId = await mockToolRun(page, `context display check ${info.project.name}`,
    [{ type: 'tool', id: 'context-tool', name: 'read', status: 'done' }], true, context);
  const trigger = page.getByRole('button', { name: 'View context usage', exact: true });
  const popup = page.locator('[data-slot="context-content"]');
  const emit = (seq: number, next: AgentContext) => page.evaluate((event) => {
    window.dispatchEvent(new CustomEvent('tool-test-event', { detail: event }));
  }, { runId, seq, data: { type: 'context', context: next } });
  await expect(trigger).toContainText('50%');
  await trigger.focus(); await page.keyboard.press('Enter');
  await expect(popup).toContainText('32.8K / 65.5K');
  await expect(popup.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
  await expect(popup.getByText('Input (excluding cache)', { exact: true }).locator('..')).toContainText('12.3K');
  await expect(popup.getByText('Output', { exact: true }).locator('..')).toContainText('567');
  await expect(popup.getByText('Cache read', { exact: true }).locator('..')).toContainText('89');
  await expect(popup.getByText('Cache write', { exact: true }).locator('..')).toContainText('10');
  await expect(popup).not.toContainText(/cost|\$/);
  await contextShot(page, 'default', info.project.name);
  await page.keyboard.press('Escape');
  await expect(popup).toBeHidden(); await expect(trigger).toBeFocused();
  await trigger.hover(); await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  await expect(popup).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await contextShot(page, 'narrow', info.project.name);
  await page.keyboard.press('Escape');
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await trigger.click();
  await emit(1001, { ...context, phase: 'compacting' });
  await expect(trigger).toContainText('Compacting');
  await expect(popup).toContainText('Compacting context…');
  await emit(1002, { ...context, tokens: null, phase: 'compacted' });
  await expect(trigger).toContainText('Context —');
  await expect(popup).toContainText('Not yet estimated');
  await expect(popup.getByRole('progressbar')).toHaveCount(0);
  // Saving requirements triggers a full refresh with the older snapshot at 1000.
  await page.getByRole('button', { name: 'Modify', exact: true }).click();
  await page.getByLabel('Answer 4', { exact: true }).fill('A refresh must not overwrite the newer context event');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Modify', exact: true })).toBeEnabled();
  await expect(trigger).toContainText('Context —');
  await trigger.click();
  await expect(popup).toContainText('Automatically compacted. Usage will update after the next model response.');
  await emit(1001, { ...context, phase: 'failed' });
  await expect(popup).not.toContainText('Compaction did not complete');
  await emit(1003, { ...context, tokens: 78_644 });
  await expect(trigger).toContainText('120%');
  await expect(popup.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
  await emit(1004, { ...context, phase: 'failed' });
  await expect(popup).toContainText('Compaction did not complete; the original context is preserved.');
  await contextShot(page, 'failed', info.project.name);
  await emit(1005, { ...context, phase: 'interrupted' });
  await expect(popup).toContainText('Compaction interrupted; the original context is preserved.');
  await contextShot(page, 'interrupted', info.project.name);
});

test('native automatic compaction streams its status, hydrates after reload and continues from the saved summary', async ({ page }, info) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const goal = `automatic compaction check ${info.project.name}`;
  await create(page, goal);
  const trigger = page.getByRole('button', { name: 'View context usage', exact: true });
  const popup = page.locator('[data-slot="context-content"]');
  await expect(trigger).toContainText('Compacting');
  await trigger.click();
  await expect(popup).toContainText('Compacting context…');
  await contextShot(page, 'compacting', info.project.name);
  await expect(popup).toContainText('Automatically compacted. Usage will update after the next model response.', { timeout: 10000 });
  await expect(popup).toContainText('Not yet estimated');
  await expect(popup.getByRole('progressbar')).toHaveCount(0);
  await contextShot(page, 'compacted', info.project.name);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  const before = await workspace(page, goal), runId = before.runs[0].id;
  const snapshot = await page.evaluate(async ({ space, run }) => {
    const { token } = await (await fetch('/api/access', { headers: { 'X-RMHTC-Client': 'browser' } })).json();
    return (await fetch(`/api/spaces/${space}/runs/${run}`, { headers: { 'X-RMHTC-Token': token } })).json();
  }, { space: before.id, run: runId });
  expect(snapshot.state).toBe('succeeded'); expect(snapshot.context.tokens).toBeNull();
  expect(snapshot.context.compaction.reason).toBe('threshold');
  expect(snapshot.context.usage.input).toBeGreaterThan(snapshot.context.contextWindow - 16_384);
  expect(snapshot.context.usage.cost).toBeGreaterThan(0.0123);
  await page.reload();
  await expect(trigger).toContainText('Context —');
  await trigger.click();
  await expect(popup).toContainText('Automatically compacted. Usage will update after the next model response.');
  expect(await page.locator('body').innerText()).not.toContain('BROWSER-COMPACTION-CHECKPOINT');
  await page.keyboard.press('Escape');
  await send(page, 'Continue after compaction and review exercises');
  await expect(page.getByText('The compacted conversation has continued.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0);
  await trigger.click();
  await expect(popup).not.toContainText('Not yet estimated');
  await expect(popup.getByRole('progressbar')).toHaveCount(1);
  const after = await workspace(page, goal);
  expect(after.runs).toHaveLength(2); expect(after.runs.every((run: { state: string }) => run.state === 'succeeded')).toBe(true);
});

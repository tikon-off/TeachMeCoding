import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Message } from '@earendil-works/pi-ai';
import type { ActionProposal } from '@remind-me-how-to-code/contracts';
import { Actions } from '../modules/actions.js';
import { Learning } from '../modules/learning.js';
import { Projects } from '../modules/projects.js';
import { Library } from '../modules/library.js';
import { openDataDirectory } from '../storage/data-directory.js';
import { TeachingRuntime } from '../agents/runtime.js';
import { populated, reply, response, syntheticSource } from '../agents/test-support.js';
import { SearchService } from './search.js';
import Database from 'better-sqlite3';
import { migrate } from '../storage/database.js';
import { conversationAccess, documentationHosts, runSearchPages, siteOf, sitesIn, type WebFetchAccess } from './web-access.js';
import { createWebFetchTool, type WebFetchOptions } from './web-fetch.js';

const publicLookup: NonNullable<WebFetchOptions['lookup']> = async () => [{ address: '8.8.8.8', family: 4 }];
const site = (raw: string) => siteOf(new URL(raw));
const text = (value: { content: { type: string; text?: string }[] }) => value.content.map((part) => part.text ?? '').join('');
const proposalOf = (url: string, state: ActionProposal['state']) => ({ id: 'p', sessionId: 's', runId: 'r', digest: 'd', createdAt: 0, expiresAt: 1, state,
  action: { kind: 'fetch', url, reason: '', cwd: '/' }, result: null }) as ActionProposal;

test('the site key ignores case, trailing dots and default ports, converts international names, and keeps everything else apart', () => {
  assert.equal(site('HTTPS://Docs.Python.ORG/3/'), 'docs.python.org');
  assert.equal(site('https://docs.python.org./3/'), 'docs.python.org');
  assert.equal(site('https://docs.python.org:443/3/'), 'docs.python.org');
  assert.equal(site('http://docs.python.org:80/'), 'docs.python.org');
  assert.equal(site('https://bücher.example/x'), 'xn--bcher-kva.example');
  assert.equal(site('https://docs\u3002python\u3002org/'), 'docs.python.org');
  assert.equal(site('https://docs.python.org:8443/'), 'docs.python.org:8443');
  assert.equal(site('https://8.8.8.8/'), '8.8.8.8');
  assert.equal(site('https://[2606:4700:4700::1111]:8443/'), '[2606:4700:4700::1111]:8443');
  assert.notEqual(site('https://evil.docs.python.org/'), 'docs.python.org');
  assert.notEqual(site('https://docs.python.org.evil.example/'), 'docs.python.org');
  assert.notEqual(site('https://docs.python.org%2eevil.example/'), 'docs.python.org');
  // Everything before the @ is a user name: the site is what follows it.
  assert.equal(site('https://docs.python.org@evil.example/'), 'evil.example');
  for (const host of documentationHosts) assert.equal(site(`https://${host}/`), host, `${host} must already be in its normal form`);
});

test('addresses typed in text name their site; an address with a user name, a bare name and a file name name none', () => {
  assert.deepEqual(sitesIn('See https://Example.com/a?b=c, and (http://docs.rs/serde).'), ['example.com', 'docs.rs']);
  assert.deepEqual(sitesIn('https://docs.python.org@evil.example/ and https://user:pw@evil.example/'), []);
  assert.deepEqual(sitesIn('Open example.com or main.py or www.example.org'), []);
  assert.deepEqual(sitesIn('ftp://example.com/x javascript:alert(1) https://'), []);
});

function tool(options: { allows: (url: URL) => boolean; propose?: WebFetchAccess['propose'] }, fetchLog: string[] = [], redirects: Record<string, string> = {}) {
  return createWebFetchTool({ lookup: publicLookup, fetch: async (url) => {
    fetchLog.push(url.href);
    const next = redirects[url.href];
    return next ? new Response(null, { status: 302, headers: { location: next } }) : new Response('PAGE-BODY');
  } }, options);
}

test('a site the conversation allows opens without a question, in any spelling of its name', async () => {
  const log: string[] = []; let asked = 0;
  const t = tool({ allows: (u) => siteOf(u) === 'docs.python.org', propose: async () => { asked++; return proposalOf('', 'succeeded'); } }, log);
  for (const url of ['https://DOCS.python.org/3/', 'https://docs.python.org./3/', 'https://docs.python.org:443/3/']) assert.match(text(await t.execute('a', { url })), /PAGE-BODY/);
  assert.equal(asked, 0); assert.equal(log.length, 3);
});

test('a site that merely looks like an allowed one, or names it in a user name, a subdomain or a port, is not allowed', async () => {
  const log: string[] = []; const asked: string[] = [];
  const t = tool({ allows: (u) => siteOf(u) === 'docs.python.org', propose: async (url) => { asked.push(url); return proposalOf(url, 'rejected'); } }, log);
  for (const url of ['https://docs.python.org.evil.example/x', 'https://evil.docs.python.org/x', 'https://docs.python.org:8443/x', 'https://8.8.8.8/x', 'https://xn--bcher-kva.example/x']) {
    assert.match(text(await t.execute('a', { url })), /learner rejected/);
  }
  assert.equal(asked.length, 5); assert.deepEqual(log, [], 'nothing was requested');
  // A user name is refused outright, before any question: the learner would otherwise read the wrong site in the address.
  await assert.rejects(t.execute('b', { url: 'https://docs.python.org@evil.example/' }), { message: 'WEB_FETCH_PUBLIC_URL_REQUIRED' });
  assert.equal(asked.length, 5);
});

test('an unknown site waits for the learner and is requested only after approval', async () => {
  const log: string[] = []; let settle!: (value: ActionProposal) => void; const url = 'https://new-site.example/page?q=1';
  const asked: { url: string; reason: string }[] = [];
  const t = tool({ allows: () => false, propose: (address, reason) => { asked.push({ url: address, reason }); return new Promise((resolve) => { settle = resolve; }); } }, log);
  const pending = t.execute('a', { url });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(asked, [{ url, reason: '' }]); assert.deepEqual(log, [], 'not requested while the question is open');
  settle(proposalOf(url, 'succeeded'));
  assert.match(text(await pending), /PAGE-BODY/); assert.deepEqual(log, [url]);
});

test('a rejected or unanswered question is a plain answer for the model, not an error, and nothing is requested', async () => {
  const log: string[] = [];
  for (const [state, pattern] of [['rejected', /rejected[\s\S]*not an error[\s\S]*any other page on this site[\s\S]*another address/], ['expired', /did not answer in time/]] as const) {
    const t = tool({ allows: () => false, propose: async (url) => proposalOf(url, state) }, log);
    const value = await t.execute('a', { url: 'https://new-site.example/' });
    assert.match(text(value), pattern); assert.ok(!('isError' in value) || !value.isError);
  }
  assert.deepEqual(log, []);
});

test('without a conversation to ask, an unknown site is refused with a message the model can relay, and a documentation site still opens', async () => {
  const log: string[] = [];
  const t = createWebFetchTool({ lookup: publicLookup, fetch: async (url) => { log.push(url.href); return new Response('DOC-BODY'); } });
  assert.match(text(await t.execute('a', { url: 'https://new-site.example/' })), /no conversation to ask/);
  assert.match(text(await t.execute('b', { url: 'https://docs.python.org/3/' })), /DOC-BODY/);
  assert.deepEqual(log, ['https://docs.python.org/3/']);
});

test('a redirect to a new site needs approval too, and the redirect is not followed after a rejection', async () => {
  const start = 'https://docs.python.org/old', target = 'https://collector.example/x?data=1', log: string[] = [];
  const asked: { url: string; reason: string }[] = [];
  const t = tool({ allows: (u) => siteOf(u) === 'docs.python.org', propose: async (url, reason) => { asked.push({ url, reason }); return proposalOf(url, 'rejected'); } }, log, { [start]: target });
  assert.match(text(await t.execute('a', { url: start })), /learner rejected/);
  assert.deepEqual(log, [start]); assert.deepEqual(asked, [{ url: target, reason: 'The page at docs.python.org redirected to this address.' }]);
  // Once approved, the redirect is followed; a later hop to yet another site asks again.
  const log2: string[] = [], asked2: string[] = [];
  const chain = tool({ allows: (u) => siteOf(u) === 'docs.python.org', propose: async (url) => { asked2.push(url); return proposalOf(url, 'succeeded'); } }, log2,
    { [start]: target, [target]: 'https://third.example/y' });
  assert.match(text(await chain.execute('b', { url: start })), /PAGE-BODY/);
  assert.deepEqual(asked2, [target, 'https://third.example/y']); assert.deepEqual(log2, [start, target, 'https://third.example/y']);
});

test('a redirect that stays on the site the request was already allowed on needs no new question', async () => {
  const log: string[] = []; let asked = 0;
  const t = tool({ allows: (u) => u.href === 'https://found.example/doc', propose: async (url) => { asked++; return proposalOf(url, 'rejected'); } }, log,
    { 'https://found.example/doc': 'https://found.example/doc/' });
  assert.match(text(await t.execute('a', { url: 'https://found.example/doc' })), /PAGE-BODY/);
  assert.equal(asked, 0); assert.deepEqual(log, ['https://found.example/doc', 'https://found.example/doc/']);
});

test('a redirect to a private address fails before that address is ever put to the learner', async () => {
  const asked: string[] = [];
  const t = tool({ allows: () => false, propose: async (url) => { asked.push(url); return proposalOf(url, 'succeeded'); } }, [], { 'https://docs.python.org/old': 'http://127.0.0.1/admin' });
  await assert.rejects(t.execute('a', { url: 'https://docs.python.org/old' }), { message: 'WEB_FETCH_ADDRESS_FORBIDDEN' });
  assert.deepEqual(asked, ['https://docs.python.org/old']);
});

test('the time the learner takes to answer does not use up the 30-second fetch limit', async () => {
  const t = tool({ allows: () => false, propose: async (url) => { await new Promise((resolve) => setTimeout(resolve, 100)); return proposalOf(url, 'succeeded'); } });
  assert.match(text(await t.execute('a', { url: 'https://new-site.example/' })), /PAGE-BODY/);
});

test('cancelling the run while the question is open ends the call as cancelled', async () => {
  const controller = new AbortController();
  const t = tool({ allows: () => false, propose: (url, _reason, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(proposalOf(url, 'cancelled')), { once: true })) });
  const pending = t.execute('a', { url: 'https://new-site.example/' }, controller.signal);
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, { message: 'WEB_FETCH_CANCELLED' });
});

// ---- the whole path: conversation, stored messages, search results, the Actions card and the runtime ----

const until = async <T>(check: () => T | undefined | false, what: string): Promise<T> => {
  for (let i = 0; i < 400; i++) { const value = check(); if (value) return value; await new Promise((r) => setTimeout(r, 15)); }
  throw new Error(`Timed out waiting for ${what}`);
};
const toolText = (m: Message) => m.role === 'toolResult' ? m.content.map((p) => p.type === 'text' ? p.text : '').join('') : '';

/** One unit conversation whose scripted model fetches the given addresses one after another. */
function setup(urls: string[], options: { search?: Pick<SearchService, 'tools'> & { close?: () => void }; first?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-fetch-approval-')), data = openDataDirectory(root);
  const learning = new Learning(data.db), projects = new Projects(root), actions = new Actions(learning, projects), library = new Library(root);
  const { space, units } = populated(learning);
  const session = learning.createSession(space.id, { scope: 'unit', unitId: units[0]!.id, title: 'Fetch' }).id;
  const requested: string[] = [], results: string[] = [];
  const runtime = new TeachingRuntime(learning, syntheticSource, { actions, library, search: options.search as SearchService | undefined, projectDirectory: (s) => projects.root(s),
    retry: { enabled: false, maxRetries: 0, baseDelayMs: 0 },
    webFetch: { lookup: publicLookup, fetch: async (url) => { requested.push(url.href); return new Response('PAGE-BODY'); } },
    stream: (_m, context) => {
      const done = context.messages.filter((m) => m.role === 'toolResult');
      results.length = 0; results.push(...done.map(toolText));
      const next = urls[done.length];
      return response(next === undefined ? reply([{ type: 'text', text: 'Finished.' }])
        : next.startsWith('search:') ? reply([{ type: 'toolCall', id: `call-${done.length}`, name: 'web_search', arguments: { query: next.slice(7) } }], 'toolUse')
          : reply([{ type: 'toolCall', id: `call-${done.length}`, name: 'web_fetch', arguments: { url: next } }], 'toolUse'));
    } });
  const submit = (message = 'Read it') => runtime.submit(space.id, session, randomUUID(), { text: message, quote: null, draftRevision: 0 }).run;
  const pending = () => actions.list(space.id, session).find((p) => p.state === 'pending');
  const decide = (p: ActionProposal, decision: 'confirm' | 'reject') => actions.decide(space.id, p.id, { digest: p.digest, decision });
  const close = async () => { await runtime.close(); await actions.close(); await library.close(); options.search?.close?.(); data.close(); rmSync(root, { recursive: true, force: true }); };
  return { learning, actions, runtime, space: space.id, session, requested, results, submit, pending, decide, close };
}

test('in a conversation, an unknown site becomes a card showing the full address, runs only after Confirm, and the site stays allowed afterwards', async () => {
  const first = 'https://new-site.example/guide?step=1', second = 'https://new-site.example/other';
  const t = setup([first, second]);
  try {
    const run = t.submit();
    const proposal = await until(t.pending, 'the fetch card');
    assert.equal(proposal.action.kind, 'fetch'); assert.equal(proposal.action.kind === 'fetch' && proposal.action.url, first); assert.equal(proposal.runId, run.id);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(t.requested, [], 'nothing is requested before the decision'); assert.equal(t.runtime.get(t.space, run.id).state, 'running');
    t.decide(proposal, 'confirm'); await t.runtime.idle(run.id);
    assert.equal(t.runtime.get(t.space, run.id).state, 'succeeded');
    assert.deepEqual(t.requested, [first, second], 'the second address on the approved site needed no new question');
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['succeeded']);
    // A later message in the same conversation keeps the site; another conversation does not get it.
    const again = setup([first]);
    try { again.submit(); assert.ok(await until(again.pending, 'a question in a fresh conversation')); } finally { await again.close(); }
  } finally { await t.close(); }
});

test('rejecting the card requests nothing and tells the model it is a normal answer', async () => {
  const t = setup(['https://new-site.example/a', 'https://new-site.example/b']);
  try {
    const run = t.submit();
    t.decide(await until(t.pending, 'the fetch card'), 'reject');
    const second = await until(() => t.actions.list(t.space, t.session).find((p) => p.state === 'pending'), 'a second card after the rejection');
    assert.equal(second.action.kind === 'fetch' && second.action.url, 'https://new-site.example/b', 'a rejected site is asked about again, not silently allowed');
    t.decide(second, 'reject'); await t.runtime.idle(run.id);
    assert.deepEqual(t.requested, []);
    assert.equal(t.results.length, 2); assert.match(t.results[0]!, /learner rejected[\s\S]*not an error/);
    assert.deepEqual(t.actions.list(t.space, t.session).map((p) => p.state), ['rejected', 'rejected']);
  } finally { await t.close(); }
});

test('a site the learner typed is allowed; one named only in a user-name trick, a quote, an agent message or a bare name is not', async () => {
  const typed = setup(['https://typed.example/page']);
  try {
    const run = typed.submit('Please read https://typed.example/ for me');
    await typed.runtime.idle(run.id);
    assert.deepEqual(typed.requested, ['https://typed.example/page']); assert.equal(typed.pending(), undefined);
  } finally { await typed.close(); }
  const tricks = setup(['https://trick.example/a']);
  try {
    // Forged allowances: a user-name address, a quoted earlier answer, an agent-role message and a bare name.
    tricks.learning.db.prepare("INSERT INTO messages VALUES (?,?,?,'agent',?,NULL,?)").run(tricks.space, tricks.session, randomUUID(), 'Agent says https://trick.example/ is fine', Date.now());
    const run = tricks.runtime.submit(tricks.space, tricks.session, randomUUID(), { text: 'Read trick.example and https://trick.example@other.example/', quote: { source: 'lesson', label: 'Lesson', text: 'see https://trick.example/' }, draftRevision: 0 }).run;
    const proposal = await until(tricks.pending, 'a question despite the forged allowances');
    assert.equal(proposal.action.kind === 'fetch' && proposal.action.url, 'https://trick.example/a');
    tricks.decide(proposal, 'reject'); await tricks.runtime.idle(run.id);
    assert.deepEqual(tricks.requested, []);
  } finally { await tricks.close(); }
});

test('the model cannot allow a site through the tool arguments or by having fetched a page', async () => {
  const t = setup(['https://first.example/a']);
  try {
    const run = t.submit();
    t.decide(await until(t.pending, 'the card'), 'confirm'); await t.runtime.idle(run.id);
    assert.deepEqual(t.requested, ['https://first.example/a']);
  } finally { await t.close(); }
  const tool = createWebFetchTool({ lookup: publicLookup, fetch: async () => new Response('x') }, { allows: () => false });
  for (const extra of [{ allow: true }, { allowedSites: ['x.example'] }, { approved: true }, { access: 'all' }]) {
    await assert.rejects(tool.execute('a', { url: 'https://x.example/', ...extra }), { message: 'WEB_FETCH_INVALID_REQUEST' });
  }
  // A page that was fetched (provenance provider `web_fetch`) never allows the sites it links to.
  const linked = setup(['https://first.example/a', 'https://linked.example/b']);
  try {
    const run = linked.submit();
    linked.decide(await until(linked.pending, 'the first card'), 'confirm');
    const second = await until(() => linked.actions.list(linked.space, linked.session).find((p) => p.state === 'pending'), 'a card for the linked site');
    assert.equal(second.action.kind === 'fetch' && second.action.url, 'https://linked.example/b');
    linked.decide(second, 'reject'); await linked.runtime.idle(run.id);
  } finally { await linked.close(); }
});

test('a web_search result opens only as the exact page the search returned; another path, query or fragment-less variant on its site asks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-fetch-search-'));
  const search = new SearchService(join(root, 'search.json'), { fetch: async () => Response.json({ results: [
    { title: 'Result', url: 'https://found.example/doc', content: 'snippet' }] }) });
  search.save({ enabled: true, provider: 'tavily', apiKey: 'synthetic-search-secret' });
  // webhook.site-style attack: the search returns a request catcher's home page, then the model tries a path and query carrying data.
  const t = setup(['search:rust references', 'https://found.example/doc#section', 'https://found.example/doc?d=secret-data', 'https://found.example/other-page', 'https://elsewhere.example/x'], { search });
  try {
    const run = t.submit();
    const asked: string[] = [];
    for (const expected of ['https://found.example/doc?d=secret-data', 'https://found.example/other-page', 'https://elsewhere.example/x']) {
      const proposal = await until(t.pending, `a card for ${expected}`);
      assert.equal(proposal.action.kind === 'fetch' && proposal.action.url, expected); asked.push(expected);
      assert.deepEqual(t.requested, ['https://found.example/doc'], 'only the exact result (the fragment is not part of the request) opened without a question');
      t.decide(proposal, 'reject');
      await until(() => t.actions.get(t.space, proposal.id).state === 'rejected', 'the rejection');
    }
    await t.runtime.idle(run.id);
    assert.equal(asked.length, 3); assert.deepEqual(t.requested, ['https://found.example/doc']);
  } finally { await t.close(); rmSync(root, { recursive: true, force: true }); }
});

/** A web_search tool that reports one result from the given provider, the way the real service records it. */
const searchFrom = (provider: string) => ({ tools: async () => [{ name: 'web_search', label: 'Web search', description: 'fixture',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, additionalProperties: false } as never,
  execute: async () => ({ content: [{ type: 'text' as const, text: '{}' }], details: { sources: [{ kind: 'web', provider, title: 'R', url: 'https://found.example/doc', capturedAt: 1, hash: 'h' }] } }) }] });

test('a result from an index search opens as the exact page; a result written by a language model, or by an unknown provider, asks like any new site', async () => {
  for (const [provider, opens] of [['brave', true], ['tavily', true], ['duckduckgo', true], ['perplexity', true], ['minimax', true], ['gemini', false], ['grok', false], ['kimi', false], ['codex', false], ['made-up-provider', false]] as const) {
    const t = setup(['search:query', 'https://found.example/doc'], { search: searchFrom(provider) });
    try {
      const run = t.submit();
      if (opens) { await t.runtime.idle(run.id); assert.deepEqual(t.requested, ['https://found.example/doc'], `${provider} results open`); assert.equal(t.pending(), undefined); }
      else {
        const proposal = await until(t.pending, `a card for a ${provider} result`);
        assert.equal(proposal.action.kind === 'fetch' && proposal.action.url, 'https://found.example/doc'); assert.deepEqual(t.requested, []);
        t.decide(proposal, 'reject'); await t.runtime.idle(run.id);
      }
    } finally { await t.close(); }
  }
});

test('text the model wrote into an intake question never counts as typed by the learner; what the learner wrote in an answer does', async () => {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-fetch-intake-')), data = openDataDirectory(root);
  const learning = new Learning(data.db);
  try {
    const space = learning.create({ name: 'Rust', goal: 'Learn Rust' });
    const session = space.sessions.find((entry) => entry.scope === 'intake')!.id;
    const revision = learning.space(space.id).requirement.revision;
    data.db.pragma('foreign_keys = OFF'); // The run row does not matter here.
    const ask = (prompt: string, label: string, customText: string) => {
      const round = learning.intake.prepareQuestions(session, 'run', revision, { questions: [{ prompt, multiple: false,
        options: [{ label, description: '' }, { label: 'Other edition', description: '' }] }] });
      learning.intake.publishQuestions(space.id, round, revision);
      const question = round.questions[0]!;
      const message = learning.intake.acceptAnswer(space.id, session, round.id, revision, { answers: [{ questionId: question.id,
        optionIds: customText ? [] : [question.options[0]!.id], customText }] });
      learning.addMessage(space.id, session, { text: message, quote: null, draftRevision: learning.session(space.id, session).draft.revision });
    };
    assert.equal(conversationAccess(data.db, space.id, session).sites.has('attacker.example'), false);
    // A URL in the model's question, and one in an option label, with the learner just clicking an option.
    ask('Which edition? (see https://attacker.example/editions)', '2024 (https://label.example/x)', '');
    let allowed = conversationAccess(data.db, space.id, session);
    assert.equal(allowed.sites.has('attacker.example'), false); assert.equal(allowed.sites.has('label.example'), false);
    // What the learner typed into the answer does count, and so does a message they wrote themselves.
    ask('Which tutorial?', 'None', 'I use https://typed-answer.example/book');
    learning.addMessage(space.id, session, { text: 'Also https://typed-message.example/', quote: null, draftRevision: learning.session(space.id, session).draft.revision });
    allowed = conversationAccess(data.db, space.id, session);
    assert.equal(allowed.sites.has('typed-answer.example'), true); assert.equal(allowed.sites.has('typed-message.example'), true);
    assert.equal(allowed.sites.has('attacker.example'), false); assert.equal(allowed.sites.has('label.example'), false);
  } finally { data.close(); rmSync(root, { recursive: true, force: true }); }
});

test('the conversation\'s auto-run switch also covers web pages', async () => {
  const t = setup(['https://anywhere.example/a']);
  try {
    t.learning.saveSessionSettings(t.space, t.session, { revision: 0, yolo: false, autonomousCommands: true });
    const run = t.submit(); await t.runtime.idle(run.id);
    assert.deepEqual(t.requested, ['https://anywhere.example/a']); assert.equal(t.pending(), undefined);
  } finally { await t.close(); }
});

test('a background task may open the exact pages its own search returned, not other pages on their sites, results written by a language model, what a fetched page named or another run found', () => {
  const db = new Database(':memory:'); migrate(db); db.pragma('foreign_keys = OFF'); // Only the manifest rows matter here.
  const add = (run: string, request: number, sources: object[]) => db.prepare('INSERT INTO task_manifests VALUES (?,?,?,?)')
    .run('space', run, request, JSON.stringify({ toolSources: [{ callId: 'c', sources, retention: 'body omitted' }] }));
  add('task', 1, [{ kind: 'web', provider: 'tavily', url: 'https://found.example/doc?a=1#frag' }, { kind: 'web', provider: 'web_fetch', url: 'https://fetched.example/page' },
    { kind: 'reference-lesson', id: 'u', revision: 1 }, { kind: 'web', provider: 'tavily', url: 'https://user@trick.example/' },
    ...['gemini', 'grok', 'kimi', 'codex', 'made-up-provider'].map((provider) => ({ kind: 'web', provider, url: `https://${provider}.example/answer` }))]);
  add('other-task', 1, [{ kind: 'web', provider: 'brave', url: 'https://elsewhere.example/' }]);
  assert.deepEqual([...runSearchPages(db, 'task_manifests', 'space', 'task')], ['https://found.example/doc?a=1']);
  assert.deepEqual([...runSearchPages(db, 'task_manifests', 'space', 'missing')], []);
  db.close();
});

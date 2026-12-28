// Explicit paid smoke command, never imported by deterministic tests. Synthetic data only.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TeachingRuntime } from '../apps/server/src/agents/runtime.js';
import { openSavedModel } from '../apps/server/src/compatibility/saved-model.js';
import { openDatabase } from '../apps/server/src/storage/database.js';
import { Learning } from '../apps/server/src/modules/learning.js';

const saved = await openSavedModel();
const root = mkdtempSync(join(tmpdir(), 'rmhtc-real-teaching-'));
const db = openDatabase(join(root, 'app.db')), learning = new Learning(db);
const { models, selection } = saved;
const runtime = new TeachingRuntime(learning, models, { projectDirectory: () => root });
const space = learning.create({ name: 'Synthetic teaching check', goal: 'Learn Python function arguments' });
const ask = async (session: string, text: string) => {
  const { run } = runtime.submit(space.id, session, randomUUID(), { text, quote: null, draftRevision: learning.session(space.id, session).draft.revision });
  await runtime.idle(run.id);
  const final = runtime.get(space.id, run.id);
  const display = learning.session(space.id, session).messages.find((message) => message.id === run.id)!;
  const reasoningCharacters = display.parts?.reduce((sum, part) => sum + (part.type === 'reasoning' ? part.text.length : 0), 0) ?? 0;
  assert.ok(reasoningCharacters > 0, 'High reasoning must actually reach durable display parts');
  console.log(JSON.stringify({ scenario: run.kind, state: final.state, error: final.error,
    reasoningCharacters, reply: display.text }));
  assert.equal(final.state, 'succeeded');
};
try {
  console.log(JSON.stringify({ provider: selection.provider, model: selection.model, data: 'synthetic disposable', execution: 'disabled' }));
  await ask(space.sessions[0]!.id, 'I know Python variables, if statements and loops. I want to understand default function arguments and be able to write a greeting function myself. I have not decided when to study, so leave the schedule empty for now.');
  let w = learning.space(space.id);
  assert.ok(w.requirement.revision > 0); assert.equal(w.requirement.confirmed, false);
  assert.doesNotMatch(w.requirement.value.rows.map((row) => row.answer).join('\n'), /\d+\s*(minutes?|hours?)/i, 'Do not invent a schedule when the user has not chosen one');
  console.log(JSON.stringify({ requirement: w.requirement.value }));
  await ask(space.sessions[0]!.id, 'I have 30 minutes today. Just study the default arguments mentioned earlier; one short unit is enough.');
  w = learning.space(space.id);
  assert.equal(w.requirement.confirmed, false);
  const answers = w.requirement.value.rows.map((row) => row.answer).join('\n');
  assert.match(answers, /30|thirty/i);
  assert.match(answers, /variables?/i);
  assert.match(answers, /greet/i);
  console.log(JSON.stringify({ requirement: w.requirement.value }));
  const planned = runtime.plan(space.id, randomUUID(), { ...w.requirement, confirmed: true });
  await runtime.idle(planned.run.id);
  const plannedFinal = runtime.get(space.id, planned.run.id);
  console.log(JSON.stringify({ scenario: 'initial-roadmap', state: plannedFinal.state, error: plannedFinal.error,
    reply: learning.session(space.id, planned.run.sessionId!).messages.find((message) => message.id === planned.run.id)?.text }));
  assert.equal(plannedFinal.state, 'succeeded');
  w = learning.space(space.id); assert.ok(w.route.content); assert.equal(w.proposals.at(-1)!.state, 'applied');
  assert.equal(w.route.revision, 1); assert.equal(w.tasks.length, 0);
  console.log(JSON.stringify({ route: w.route.content }));
  assert.equal(w.route.content.stages.flatMap((stage) => stage.units).length, 1, 'Respect the requested one-unit scope');
  await ask(space.sessions[1]!.id, 'Only change the route description: add “Predict first, then verify.” at the start, and keep the existing stages, units and everything else.');
  const adjustment = learning.space(space.id);
  assert.deepEqual(adjustment.route, w.route, 'An adjustment must not replace the route before approval');
  assert.equal(adjustment.proposals.at(-1)!.state, 'pending');
  assert.match(adjustment.proposals.at(-1)!.content.note, /predict first, then verify/i);
  assert.deepEqual(adjustment.proposals.at(-1)!.content.stages, w.route.content.stages);
  // A pending route proposal blocks lesson generation, so the learner declines it before the lesson is written.
  learning.rejectProposal(space.id, adjustment.proposals.at(-1)!.id, {});
  const unit = learning.space(space.id).route.content!.stages[0]!.units[0]!.id;
  const lesson = runtime.generate(space.id, unit, randomUUID(), { kind: 'lesson', revision: 0 }); await runtime.idle(lesson.id);
  const final = runtime.get(space.id, lesson.id); console.log(JSON.stringify({ scenario: 'lesson', state: final.state, error: final.error }));
  assert.equal(final.state, 'succeeded'); assert.ok(learning.unit(space.id, unit).lesson?.content.trim());
  writeFileSync(join(root, 'sample.py'), 'def greet(name="Ada"):\n    return "Hi " + name\n');
  const session = learning.createSession(space.id, { scope: 'unit', unitId: unit, title: 'Synthetic tutoring' });
  await ask(session.id, 'Read only the synthetic sample.py in the current directory and explain how the return value differs between calling with no argument and passing Lin. Do not read other files. Do not run code. Submit one learning conclusion about default arguments for the user to adopt.');
  assert.ok(learning.conclusions(space.id).length);
  const reads = (db.prepare("SELECT COUNT(*) n FROM agent_messages WHERE json_extract(value,'$.role')='toolResult' AND json_extract(value,'$.toolName')='read' AND json_extract(value,'$.isError')=0").get() as { n: number }).n;
  assert.ok(reads > 0, 'Real tutor completed a read, not just a claim in its reply');
  const questions = runtime.generate(space.id, unit, randomUUID(), { kind: 'assessment', revision: 0 });
  await runtime.idle(questions.id);
  const questionsFinal = runtime.get(space.id, questions.id);
  console.log(JSON.stringify({ scenario: 'assessment', state: questionsFinal.state, error: questionsFinal.error }));
  assert.equal(questionsFinal.state, 'succeeded');
  const spec = learning.unit(space.id, unit).assessment!;
  assert.equal(spec.revision, 1);
  const evaluation = runtime.generate(space.id, unit, randomUUID(), { kind: 'evaluation', revision: 0, specRevision: spec.revision,
    q1: 'A default argument is used when the call omits the argument; passing one explicitly overrides the default. Here Ada is used when name is not passed, and Lin when Lin is passed.',
    q2: 'def greet(name="Ada"):\n    return "Hi " + name\n' });
  learning.saveAssessmentDraft(space.id, unit, { revision: 0, q1: 'New draft written during evaluation; not part of the submission', q2: 'new draft' });
  await runtime.idle(evaluation.id);
  const evaluationFinal = runtime.get(space.id, evaluation.id);
  console.log(JSON.stringify({ scenario: 'evaluation', state: evaluationFinal.state, error: evaluationFinal.error }));
  assert.equal(evaluationFinal.state, 'succeeded');
  const record = learning.unit(space.id, unit).records[0]!;
  if (spec.q2Kind === 'code') { assert.equal(record.result, 'unverified'); assert.equal(record.valid, false); }
  assert.equal(learning.unit(space.id, unit).draft.q1, 'New draft written during evaluation; not part of the submission');
  console.log(JSON.stringify({ q2Kind: spec.q2Kind, result: record.result, verification: record.verification, attempt: record.attempt }));
  console.log(JSON.stringify({ requests: (db.prepare('SELECT COUNT(*) AS n FROM context_manifests').get() as { n: number }).n,
    taskRequests: (db.prepare('SELECT COUNT(*) AS n FROM task_manifests').get() as { n: number }).n,
    lessonCharacters: learning.unit(space.id, unit).lesson!.content.length, conclusions: learning.conclusions(space.id).length, reads }));
} finally { await runtime.close(); db.close(); saved.close(); rmSync(root, { recursive: true, force: true }); }

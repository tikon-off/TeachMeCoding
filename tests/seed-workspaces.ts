import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openDatabase } from '../apps/server/src/storage/database.js';
import { Learning } from '../apps/server/src/modules/learning.js';
import { Assessments } from '../apps/server/src/modules/assessments.js';
import { Projects } from '../apps/server/src/modules/projects.js';
import { conceptIntake } from '../apps/server/src/agents/test-support.js';

// Test-only fixture writer. This module is never imported by either application.
export function seedWorkspaces(root: string, names = { learning: 'Storage check Rust', other: 'Another Python space' }) {
  const db = openDatabase(join(root, 'app.db')); const learning = new Learning(db);
  try {
    const space = learning.create({ name: names.learning, goal: 'Write my own command-line tool' });
    learning.saveRequirement(space.id, { ...space.requirement, value: { rows: [{ question: 'What do you want to accomplish?', answer: 'Write my own command-line tool' }] }, intake: conceptIntake, confirmed: true });
    const units = ['Ownership and borrowing', 'Error handling'].map((title) => ({ id: randomUUID(), title, summary: 'Persistence acceptance material, not from a model', goals: ['Save learning records'] }));
    const content = { note: 'Acceptance data: two independent units.', stages: [{ id: randomUUID(), title: 'Language basics', units }] };
    const route = space.sessions.find((s) => s.scope === 'route')!.id;
    learning.applyProposal(space.id, learning.proposeRoute(space.id, route, content).id);
    for (const unit of units) {
      learning.createSession(space.id, { scope: 'unit', unitId: unit.id, title: unit.title });
      learning.saveLesson(space.id, unit.id, { title: unit.title, content: `This is the acceptance lesson for ${unit.title}.\n\nPlease keep questions and code quotes in this unit conversation.` });
      learning.saveAssessmentSpec(space.id, unit.id, { q1: 'Explain this concept', q2: 'Write the practice code', starter: '' });
    }
    learning.saveAssessmentDraft(space.id, units[0]!.id, { revision: 0, q1: 'Historical explanation', q2: 'Historical code' });
    const record = learning.saveAssessmentResult(space.id, units[0]!.id, 1, { result: 'needs_work', summary: 'Acceptance record: more evidence needed', mastered: ['Basic concepts'], concerns: ['Add a borrowing example'], evidence: ['The explanation is saved'], toVerify: ['Actual execution is not yet verified'] });
    const other = learning.create({ name: names.other, goal: 'Learn Python' });
    const projects = new Projects(root);
    projects.create(space.id, { path: 'src', kind: 'directory' });
    projects.create(space.id, { path: 'src/main.rs', kind: 'file' });
    projects.save(space.id, { ...projects.read(space.id, 'src/main.rs'), content: 'fn main() { println!("17"); }\n' });
    return { root, spaceId: space.id, unitIds: units.map((u) => u.id), otherId: other.id, recordId: record.id };
  } finally { db.close(); }
}

// Review has its own space, so its mandatory decision cannot block unrelated
// persistence, layout or editor tests that share the normal Rust fixture.
export function seedRouteReview(root: string) {
  const db = openDatabase(join(root, 'app.db')), learning = new Learning(db), assessments = new Assessments(learning);
  try {
    const space = learning.create({ name: 'Learning path adjustment check', goal: 'Keep learning records and refine the rest of the path' });
    learning.saveRequirement(space.id, { ...space.requirement, value: { rows: [{ question: 'Learning goal', answer: 'Build a reliable command-line tool in Rust' }] }, intake: conceptIntake, confirmed: true });
    const unit = (title: string, summary: string, goals: string[]) => ({ id: randomUUID(), title, summary, goals });
    const learned = [unit('Rust basic syntax', 'Variables, branches and loops: the basics for expressing programs.', ['Explain variables and control flow']),
      unit('Ownership and moves', 'Understand value owners and move semantics.', ['Trace a value’s owner'])];
    const project = unit('Command-line project', 'Build a small tool.', ['Write a command-line program']);
    const removed = unit('Introduction to concurrency', 'A first look at threads.', ['Create a thread']);
    const before = { note: 'Learn the language basics first, then finish a small project, and finally learn concurrency.', stages: [
      { id: randomUUID(), title: 'Language basics', units: learned },
      { id: randomUUID(), title: 'Projects and extensions', units: [project, removed] },
    ] };
    const routeSession = space.sessions.find((session) => session.scope === 'route')!.id;
    learning.applyProposal(space.id, learning.proposeRoute(space.id, routeSession, before).id);
    for (const unit of learned) {
      learning.createSession(space.id, { scope: 'unit', unitId: unit.id, title: unit.title });
      learning.saveLesson(space.id, unit.id, { title: unit.title, content: `Saved lesson: ${unit.title}.\n\nHistorical content stays unchanged.` });
      assessments.saveSpec(space.id, unit.id, { public: { q1: 'Explain the limits of a concept', q2: 'Compare two examples', q2Kind: 'reasoning' },
        rubric: { q1: { answer: 'Concrete explanation', criteria: ['Give an example'] }, q2: { answer: 'Explain the difference', criteria: ['Identify the boundary'] } } },
      { requirement: learning.space(space.id).requirement.revision, route: 1, lesson: 1 }, 0);
      const fixed = assessments.submit(space.id, unit.id, { kind: 'evaluation', revision: 0, specRevision: 1, q1: 'Concrete explanation with examples', q2: 'Compare and explain the boundary difference' });
      assessments.grade(space.id, unit.id, fixed, { result: 'pass', summary: 'The concept explanation was verified' });
    }
    const supplements = [unit('Borrowing rules and references', 'Add the borrowing rules missed after ownership, distinguishing shared from mutable references.', ['Explain the boundary between shared and mutable borrows']),
      unit('Lifetimes and scope', 'Using the existing ownership lesson, understand how long references are valid.', ['Decide whether a reference can be returned safely'])];
    const after = { note: 'Keep the two passed units, add borrowing and lifetimes, split the project exercise into smaller parts and postpone concurrency.', stages: [
      { id: randomUUID(), title: 'Supplementary basics', units: supplements },
      { ...before.stages[0]!, units: learned },
      { ...before.stages[1]!, title: 'Project practice', units: [{ ...project, title: 'Word counter: input and error handling',
        summary: 'Read the file step by step, count words and report errors, making the exercise and acceptance boundary of each step explicit.', goals: ['Read and count the file', 'Handle missing files and empty input'] }] },
    ] };
    const proposal = learning.proposeRoute(space.id, routeSession, after);
    return { spaceId: space.id, routeSession, before, after, proposalId: proposal.id, learnedIds: learned.map((unit) => unit.id), removedId: removed.id };
  } finally { db.close(); }
}

import { Type } from '@earendil-works/pi-ai';
import { fileProposalSchema, conclusionSchema, type ActionProposal } from '@remind-me-how-to-code/contracts';
import { BusinessError, type Learning } from '../modules/learning.js';
import type { Actions } from '../modules/actions.js';
import type { FrozenContext } from './context.js';
import type { ScenarioRun } from './runtime.js';
import { readTools } from './read-tools.js';
import type { ReadScope } from './read-scope.js';
import { createRouteTools } from './route-tools.js';
import { baseline } from './tasks.js';
import { createIntakeTools } from './intake-tools.js';
import { createLessonChangeTools } from './lesson-tools.js';

export function createScenario(learning: Learning, input: FrozenContext, runId: string, cwd?: string, actions?: Actions, scope?: ReadScope): ScenarioRun {
  if (input.scenario === 'intake') return createIntakeTools(learning, input, runId);
  if (input.scenario === 'roadmap') {
    const initial = input.route!.content === null;
    const draft = createRouteTools(input.route!.content, input.progress);
    return {
      tools: draft.tools,
      commit() {
        const proposal = draft.proposal();
        if (initial && !proposal) throw new BusinessError(422, { code: 'ROUTE_ARTIFACT_MISSING' });
        if (proposal) {
          const saved = learning.proposeRoute(input.spaceId, input.sessionId!, proposal, { requirement: input.requirement.revision, route: input.route!.revision }, runId);
          if (initial) learning.applyProposal(input.spaceId, saved.id);
        }
      },
    };
  }
  let conclusion: ReturnType<typeof conclusionSchema.parse> | undefined;
  const lesson = input.lesson ? createLessonChangeTools(input) : undefined;
  const proposals: ActionProposal[] = [];
  const proposalTools: ScenarioRun['tools'] = actions ? [
    { name: 'propose_file_change', label: 'Propose file change', description: 'Propose full new content for one project file. Does not write immediately; the host requests user confirmation or automatically accepts it in YOLO mode after normal completion.',
      parameters: Type.Unsafe<ReturnType<typeof fileProposalSchema.parse>>(JSON.parse(JSON.stringify(fileProposalSchema.toJSONSchema()))),
      async execute(_id, args) {
        const p = actions.prepare(input.spaceId, input.sessionId!, runId, 'file', args); proposals.push(p);
        return { content: [{ type: 'text', text: 'The file change is staged and has not been applied. After a normal finish, the host handles it according to the current approval mode.' }], details: {} };
      } },
  ] : [];
  return { tools: [...(cwd ? readTools(cwd, scope) : []), ...proposalTools, ...(lesson?.tools ?? []), {
    name: 'submit_learning_conclusion', label: 'Draft learning conclusion', description: 'Stage a specific learning conclusion for user adoption; never infer mastery or assign a score.',
    parameters: Type.Unsafe<ReturnType<typeof conclusionSchema.parse>>(JSON.parse(JSON.stringify(conclusionSchema.toJSONSchema()))),
    async execute(_id, args) {
      conclusion = conclusionSchema.parse(args);
      return { content: [{ type: 'text', text: 'Awaiting user adoption; this does not mean the assessment passed.' }], details: {} };
    },
  }], commit() {
    const candidate = lesson?.candidate();
    if (candidate) learning.proposeLesson(input.spaceId, input.unitId!, candidate, baseline(input), { kind: 'run', id: runId }, [], input.sessionId!);
    if (conclusion) learning.proposeConclusion(input.spaceId, input.unitId!, runId, conclusion, baseline(input));
    for (const proposal of proposals) actions!.save(input.spaceId, proposal);
  } };
}

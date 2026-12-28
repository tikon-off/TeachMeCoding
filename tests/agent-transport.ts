import { createAssistantMessageEventStream, type AssistantMessage, type JsonObject } from '../apps/server/node_modules/@earendil-works/pi-ai/dist/index.js';
import type { StreamFn } from '../apps/server/node_modules/@earendil-works/pi-agent-core/dist/index.js';
import { reply, response, routeReply } from '../apps/server/src/agents/test-support.js';

// Deterministic test provider ONLY. Real HTTP, SQLite, Pi loop and UI are not mocked.
let evaluationFailed = false;
let planningFailed = false;
const failedIntakeAnswers = new Set<string>();
export const agentTransport: StreamFn = async (_model, context, options) => {
  if (options?.maxTokens !== undefined) {
    await new Promise((resolve) => setTimeout(resolve, 1800));
    if (options.signal?.aborted) return response(reply([], 'aborted'));
    return response({ ...reply([{ type: 'text', text: 'BROWSER-COMPACTION-CHECKPOINT: The learning goal was discussed; next, keep reviewing the exercises.' }]), timestamp: Date.now(),
      usage: { input: 23, output: 9, cacheRead: 5, cacheWrite: 0, totalTokens: 37, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0034 } } });
  }
  const last = context.messages.at(-1);
  const user = [...context.messages].reverse().find((m) => m.role === 'user');
  const text = JSON.stringify(user?.content);
  const all = JSON.stringify(context);
  if (text.includes('automatic compaction check')) {
    const result = reply([{ type: 'text', text: 'This round discusses input and boundaries first.' + 'Compare empty input with two inputs and explain each result.'.repeat(40) }]);
    return response({ ...result, timestamp: Date.now(), usage: { ...result.usage,
      input: _model.contextWindow - 16_384, totalTokens: _model.contextWindow - 16_377,
      cost: { ...result.usage.cost, total: 0.0123 } } });
  }
  if (text.includes('Continue after compaction')) {
    if (!all.includes('BROWSER-COMPACTION-CHECKPOINT') || all.includes('automatic compaction check')) throw new Error('Compacted native context was not restored');
    return response({ ...reply([{ type: 'text', text: 'The compacted conversation has continued.' }]), timestamp: Date.now() });
  }
  const has = (name: string) => context.messages.some((m) => m.role === 'system' && m.toolsAdded?.some((t) => t.name === name));
  const roadmap = has('submit_route') || has('submit_route_proposal');
  if (has('submit_requirement_draft') && text.includes('tool error check')) {
    if (last?.role === 'toolResult') {
      if (!context.messages.some((m) => m.role === 'toolResult' && m.toolName === 'web_fetch' && m.isError)) throw new Error('Expected a failed fetch result');
      return response(reply([{ type: 'text', text: 'The follow-up fetch did not finish; the requirement draft is organized, please review it.' }]));
    }
    const draft = { type: 'toolCall' as const, id: 'error-fixture-draft', name: 'submit_requirement_draft', arguments: {
      rows: [{ question: 'What do you want to learn?', answer: 'Understand file reading and error handling' }],
    } };
    const fetch = { type: 'toolCall' as const, id: 'error-fixture-fetch', name: 'web_fetch', arguments: { url: 'http://127.0.0.1/private' } };
    return response(reply(text.includes('fetch-first-failure') ? [fetch, draft] : [draft, fetch], 'toolUse'));
  }
  if (has('ask_user_question') && all.includes('adaptive intake check')) {
    const current = context.messages.slice(context.messages.findLastIndex((m) => m.role === 'user') + 1);
    const results = current.filter((m) => m.role === 'toolResult');
    const fields = { rows: [
      { question: 'What do you want to learn?', answer: 'Learn streaming parsing in Cedar 4.7.2' },
      { question: 'Existing experience?', answer: 'Can write loops, has not built a parser yet' },
      { question: 'What do you want to accomplish?', answer: 'Handle bad input in a local ledger' },
      { question: 'Schedule?', answer: 'Twice a week, 30 minutes each' },
    ] };
    const call = (name: string, args: JsonObject) => response(reply([{ type: 'toolCall', id: `intake-${results.length}-${name}`, name, arguments: args }], 'toolUse'));
    if (text.includes('adaptive intake check')) {
      if (!results.length) return response(reply([
        { type: 'toolCall', id: 'intake-draft', name: 'submit_requirement_draft', arguments: fields },
        { type: 'toolCall', id: 'intake-questions', name: 'ask_user_question', arguments: { questions: [
          { prompt: 'Which outcome do you want to finish first?', multiple: false, options: [
            { label: 'Offline command-line tool', description: 'Read local files without deploying a service' },
            { label: 'Browser demo', description: 'Interactively show the parsing process' },
          ] },
          { prompt: 'Which skills should be practiced first?', multiple: true, options: [
            { label: 'Spot bad input', description: 'Practice error handling and boundaries' },
            { label: 'Measure memory', description: 'Understand the resource limits of streaming' },
            { label: 'Explain state', description: 'Can explain what must be kept when splitting into blocks' },
          ] },
          { prompt: 'Which material should practice use first?', multiple: false, options: [
            { label: 'Synthetic records', description: 'Start with examples that can be shared publicly' },
            { label: 'My own anonymized data', description: 'Do not upload raw private data' },
          ] },
          { prompt: 'How should the practice be checked?', multiple: true, options: [
            { label: 'Automated tests', description: 'Check output and boundaries' },
            { label: 'Step-by-step explanation', description: 'Explain the process' },
          ] },
        ].slice(0, text.includes('single question') ? 1 : text.includes('four questions') ? 4 : 2) } },
      ], 'toolUse'));
      return response(reply([{ type: 'text', text: 'First confirm the outcome and practice focus, then verify the technical material that affects the route.' }]));
    }
    const space = all.match(/spaceId=\\"([^\\]+)\\"/)?.[1] ?? '';
    if (text.includes('fail once after answering') && !failedIntakeAnswers.has(space)) {
      failedIntakeAnswers.add(space); return response(reply([], 'error'));
    }
    if (!results.length) return call('web_fetch', { url: 'https://docs.example.org/cedar/4.7.2', extractMode: 'text' });
    if (results.length === 1) {
      const content = '# Cedar (acceptance fixture project) 4.7.2\n\nCedar parses records block by block (deterministic acceptance material, not real product documentation).\n\n## Learning scope\n\nHandle bad input in a command-line ledger and practice chunk state and error handling.\n\n| Item | Content |\n| --- | --- |\n| Applicable version | 4.7.2 |\n| Runtime | Node 24 |\n\n## Practice suggestions\n\nStart with bad input and chunk boundaries, then compare memory use.\n\n```ts\n  parse("a");\n```\n\n## To be added\n\nPerformance benchmarks are left for the practice stage and do not block the route.\n\n## Sources\n\n[Official documentation](https://docs.example.org/cedar/4.7.2)\n';
      const hostile = all.includes('untrusted Markdown check') ? '\n<script>window.__researchInjected = true</script>\n<img src="https://research-tracker.example/raw" onerror="window.__researchInjected = true">\n\n![tracking image](https://research-tracker.example/pixel)\n\n[dangerous script](javascript:alert(1))\n\n[local service](http://127.0.0.1:4310/private)\n\n[link with credentials](https://user:secret@public.org/private)\n' : '';
      return call('write_research_document', { content: content + hostile });
    }
    if (results.length === 2) return call('submit_requirement_draft', fields);
    return response(reply([{ type: 'text', text: 'Answers and pinned-version material are saved; review the summary before confirming.' }]));
  }
  if (text.includes('reasoning check')) {
    if (options?.reasoning !== 'high') throw new Error('Expected high reasoning');
    const message = last?.role === 'toolResult'
      ? reply([{ type: 'thinking', thinking: 'The tool returned. Check the study time and goals.', thinkingSignature: 'PRIVATE-SIGNATURE' },
        { type: 'text', text: '## Learning suggestions\n\nThe goal is organized.\n\n| Item | Plan |\n| --- | --- |\n| Practice | Twice a week |\n\n```python\nprint("hello")\n```\n\nUse `print` to output text.' }])
      : reply([{ type: 'thinking', thinking: 'Check the existing background first. Then separate goals from time. Finally organize the requirements.', thinkingSignature: 'PRIVATE-SIGNATURE' },
        { type: 'text', text: 'I will organize the goal first.' },
        has('submit_learning_conclusion') ? { type: 'toolCall', id: 'reasoning-conclusion', name: 'submit_learning_conclusion', arguments: { text: 'Keep practicing based on your existing background.' } }
        : { type: 'toolCall', id: 'reasoning-draft', name: 'submit_requirement_draft', arguments: {
          rows: [
            { question: 'What do you want to learn?', answer: 'Learn Python' },
            { question: 'Existing experience?', answer: 'Already knows the basics of variables' },
            { question: 'What do you want to accomplish?', answer: 'Write a small program' },
            { question: 'Schedule?', answer: 'Twice a week' },
          ],
        } }], 'toolUse');
    const stream = createAssistantMessageEventStream();
    void (async () => {
      const partial: AssistantMessage = { ...message, content: [], stopReason: 'pending' };
      stream.push({ type: 'start', partial: structuredClone(partial) });
      for (const [contentIndex, part] of message.content.entries()) {
        if (part.type === 'thinking') {
          partial.content.push({ ...part, thinking: '' });
          stream.push({ type: 'thinking_start', contentIndex, partial: structuredClone(partial) });
          for (const delta of part.thinking.match(/[^.]+\.?/g) ?? []) {
            await new Promise((resolve) => setTimeout(resolve, 800));
            if (options.signal?.aborted) { stream.push({ type: 'error', reason: 'aborted', error: { ...partial, stopReason: 'aborted' } }); return; }
            const current = partial.content[contentIndex];
            if (current?.type === 'thinking') current.thinking += delta;
            stream.push({ type: 'thinking_delta', contentIndex, delta, partial: structuredClone(partial) });
          }
          stream.push({ type: 'thinking_end', contentIndex, content: part.thinking, partial: structuredClone(partial) });
        } else {
          partial.content.push(part);
          if (part.type === 'text') {
            stream.push({ type: 'text_start', contentIndex, partial: structuredClone(partial) });
            stream.push({ type: 'text_delta', contentIndex, delta: part.text, partial: structuredClone(partial) });
            stream.push({ type: 'text_end', contentIndex, content: part.text, partial: structuredClone(partial) });
          }
        }
      }
      stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
    })();
    return stream;
  }
  if (has('submit_lesson') && !context.messages.some((m) => m.role === 'toolResult' && m.toolName === 'submit_lesson')) {
    const call = (name: string, args: JsonObject) => response(reply([{ type: 'toolCall', id: name, name, arguments: args }], 'toolUse'));
    const routeResult = context.messages.find((m) => m.role === 'toolResult' && m.toolName === 'read_learning_route');
    if (!routeResult || routeResult.role !== 'toolResult') return call('read_learning_route', {});
    if (routeResult.isError) throw new Error('Expected a readable frozen route');
    const route = JSON.parse(routeResult.content.filter((part) => part.type === 'text').map((part) => part.text).join('')) as {
      currentUnitId: string; stages: { units: { unitId: string; title: string; hasLesson: boolean }[] }[];
    };
    const units = route.stages.flatMap((stage) => stage.units), index = units.findIndex((unit) => unit.unitId === route.currentUnitId);
    if (index < 0) throw new Error('Current unit missing from full route');
    const previous = units.slice(0, index).findLast((unit) => unit.hasLesson);
    const previousResult = context.messages.find((m) => m.role === 'toolResult' && m.toolName === 'read_reference_lesson');
    if (previous && !previousResult) return call('read_reference_lesson', { unitId: previous.unitId });
    if (previousResult?.role === 'toolResult' && previousResult.isError) throw new Error('Expected a readable previous lesson');
    const regenerating = context.messages.some((message) => message.role === 'user'
      && (typeof message.content === 'string' ? message.content : message.content.filter((part) => part.type === 'text').map((part) => part.text).join(''))
        .includes('<source kind="lesson"'));
    if (regenerating) await new Promise((resolve) => setTimeout(resolve, 500));
    return call('submit_lesson', {
      title: units[index]!.title + (regenerating ? ' (regenerated)' : ''), content: [
        previous ? 'Building on the command-line arguments introduced in the previous unit, continue understanding input boundaries.' : 'Start with a small tool to understand command-line arguments.',
        '## Where arguments come from\n\nCommand-line arguments are strings supplied by the caller when the program starts.',
        '```python file=args.py\nimport sys\nprint(sys.argv[1:])\n```',
        '> [!TIP]\n> This example has not been run on this machine yet.You can bring it into the IDE and try it yourself.',
        '::::practice\nCompare passing zero arguments with passing two.\n\n:::hint\nFirst observe how `sys.argv[1:]` excludes the program name.\n:::\n\n:::solution\nZero arguments give an empty list; two arguments give a list containing two strings.\n:::\n::::',
        ...(regenerating ? ['## Reorganized\n\nThis regeneration becomes a lesson proposal; the original lesson stays in effect until it is accepted.'] : []),
      ].join('\n\n'),
    });
  }
  if (has('propose_lesson_change') && ['lesson proposal A', 'Refine from the applied lesson', 'Change only the lesson title', 'lesson quote baseline', 'subtle lesson edit'].some((request) => text.includes(request))) {
    const turn = context.messages.slice(context.messages.findLastIndex((message) => message.role === 'user') + 1);
    const read = turn.find((message) => message.role === 'toolResult' && message.toolName === 'read_current_lesson');
    if (!read || read.role !== 'toolResult') return response(reply([{ type: 'toolCall', id: 'read-applied-lesson', name: 'read_current_lesson', arguments: {} }], 'toolUse'));
    if (read.isError || turn.some((message) => message.role === 'toolResult' && message.isError)) throw new Error('Lesson review fixture tool failed');
    const applied = read.content.filter((part) => part.type === 'text').map((part) => part.text).join('');
    const split = applied.indexOf('\n\n'), title = applied.slice('Lesson: '.length, split), content = applied.slice(split + 2);
    const revised = text.includes('Refine from the applied lesson');
    if (revised && content.includes('Exists only in lesson proposal A')) throw new Error('Rejected candidate became the applied baseline');
    if (!turn.some((message) => message.role === 'toolResult' && message.toolName === 'propose_lesson_change')) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      const supplement = [
        '## Additional explanation A', 'Exists only in lesson proposal A.',
        '| Input case | How to respond |\n| --- | --- |\n| Missing argument | Show an error message |',
        '$$\nf(x) = x + 1\n$$',
        '```mermaid\nflowchart LR\nRead --> Validate --> Explain\n```',
      ].join('\n\n');
      const change = {
        title: text.includes('Change only the lesson title') ? 'Arguments and input: boundaries in detail' : revised ? 'Arguments and input: step-by-step practice' : title,
        content: text.includes('Change only the lesson title') ? content : content.replace('Command-line arguments are strings supplied by the caller when the program starts.',
          'Command-line arguments are passed in by the caller when the program starts; Reading, validating and error messages need separate handling.')
          + (revised ? '\n\n## Step-by-step practice\n\n1. First read one argument.\n2. Compare empty input with two arguments.\n3. Show an error message for missing arguments.\n'
            : `\n\n${supplement}\n`),
        note: text.includes('Change only the lesson title') ? 'Only the lesson title changed; the body, examples and exercises stay the same.'
          : revised ? 'Keep the applied example and add a three-step exercise on reading, validating and error messages from the original lesson.' : 'Refine the argument notes and add a supplementary section; the original example and exercise are kept.',
      };
      if (text.includes('lesson quote baseline')) {
        change.content = `${content}\n\n## Sources and formatting\n\n[Argument notes](https://docs.example.org/args/v1 "old note")\n\n**Preserved**\n\nThe last paragraph stays unchanged.`;
        change.note = 'Add reference links and a formatting example.';
      } else if (text.includes('subtle lesson edit')) {
        change.content = content.replace('https://docs.example.org/args/v1 "old note"', 'https://docs.example.org/args/v2 "new note"')
          .replace('## Sources and formatting\n\n', '## Sources and formatting\n\n\n').replace('**Preserved**', '__Preserved__') + '\r\n';
        change.note = 'Only the link address, hover note, Markdown markers, paragraph spacing and trailing newline changed; the body wording is unchanged.';
      }
      return response(reply([{ type: 'toolCall', id: 'propose-lesson-review', name: 'propose_lesson_change', arguments: change }], 'toolUse'));
    }
    return response(reply([{ type: 'text', text: 'A lesson change was proposed; review the change in the lesson, then accept or reject it.' }]));
  }
  if (last?.role !== 'toolResult') {
    if (has('propose_file_change') && text.includes('local proposal file')) return response(reply([{ type: 'toolCall', id: 'local-proposal', name: 'propose_file_change',
      arguments: { path: 'proposal.sh', content: text.includes('replace') ? '# Use the caller input\nprintf "UPDATED_83\\n"\n' : 'printf "CONFIRMED_47\\n"\n', reason: 'Add a runnable exercise' },
    }], 'toolUse'));
    if (text.includes('OAuth renewal failure')) return response({ ...reply([], 'error'),
      errorMessage: `OAuth refresh failed for ${_model.provider}: OpenAI OAuth token request failed (400): {"error":"invalid_grant","private":"PRIVATE-OAUTH-TOKEN"}`,
    });
    if (text.includes('failing')) return response(reply([], 'error'));
    if (has('submit_evaluation') && all.includes('FAIL-ONCE') && !evaluationFailed) { evaluationFailed = true; return response(reply([], 'error')); }
    if (has('submit_assessment') && all.includes('lightweight assessment check')) return response(reply([{ type: 'toolCall', id: 'minimal-assessment', name: 'submit_assessment', arguments: {
      public: { q1: '  ## Long question stem check\n\n' + 'Explain where the arguments passed at startup come from and why different inputs change the program output.'.repeat(10)
        + '\n\n- Distinguish input from the program name\n- Explain how empty input is handled\n', q2: 'Compare the cases of zero and two arguments.', q2Kind: 'reasoning' },
      rubric: { q1: { answer: 'PRIVATE-RUBRIC', criteria: ['Explain the caller'] }, q2: { answer: 'PRIVATE-CODE', criteria: ['Describe the boundary'] } },
    } }], 'toolUse'));
    if (has('submit_evaluation') && all.includes('Long question stem check')) return response(reply([{ type: 'toolCall', id: 'minimal-grade', name: 'submit_evaluation', arguments: {
      result: 'needs_work', summary: 'Please add an explanation for different inputs.',
    } }], 'toolUse'));
    if (has('submit_assessment')) return response(reply([{ type: 'toolCall', id: 'assessment-call', name: 'submit_assessment', arguments: {
      public: { q1: 'Explain where command-line arguments come from', q2: all.includes('pure reasoning') ? 'Explain the difference between zero and two arguments' : 'Read and print the number of arguments', starter: all.includes('real code assessment') ? '// Print the number of arguments\n' : 'import sys\n', q2Kind: all.includes('pure reasoning') ? 'reasoning' : 'code',
        ...(!all.includes('pure reasoning') ? { execution: { language: all.includes('real code assessment') ? 'javascript' : 'python', cases: [{ args: ['red', 'blue'], expected: '2' }, { args: [], expected: '0' }] } } : {}) },
      rubric: { q1: { answer: 'PRIVATE-RUBRIC', criteria: ['Caller'] }, q2: { answer: 'PRIVATE-CODE', criteria: ['Correct count'] } },
    } }], 'toolUse'));
    // Intentionally proposes pass even for wrong code: browser tests must exercise the host's override.
    // Real-provider UX verification is separate; this fixture cannot prove evaluation quality.
    if (has('submit_evaluation')) return response(reply([{ type: 'toolCall', id: 'evaluation-call', name: 'submit_evaluation', arguments: {
      result: 'pass', summary: 'This submission meets the question requirements.', mastered: [], concerns: [], evidence: ['The explanation answer says arguments are passed in when the program starts, not produced by the program itself.'], toVerify: [],
    } }], 'toolUse'));
    if (has('submit_learning_conclusion')) return response(reply([{ type: 'toolCall', id: 'conclusion-call', name: 'submit_learning_conclusion', arguments: {
      text: 'Command-line arguments come from the caller that starts the program; reading arguments is not validating them.',
    } }], 'toolUse'));
    if (!roadmap && !text.includes('slow')) return response(reply([{ type: 'toolCall', id: 'draft-call', name: 'submit_requirement_draft', arguments: {
      rows: [
        { question: 'What do you want to learn?', answer: text.includes('lightweight assessment check') ? 'lightweight assessment check' : text.includes('pure reasoning') ? 'pure reasoning' : text.includes('real code assessment') ? 'real code assessment' : 'Build a command-line tool' },
        { question: 'Existing experience?', answer: 'Python automation experience' },
        { question: 'What do you want to accomplish?', answer: 'Finish a usable tool' },
        { question: 'Schedule?', answer: '3 hours a week for 6 weeks' },
      ],
    } }], 'toolUse'));
  }
  if (roadmap) {
    if (last?.role === 'toolResult' && last.toolName === 'submit_route' && all.includes('PLAN-SLOW')) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    const adjustment = has('submit_route_proposal');
    if (last?.role !== 'toolResult') {
      await new Promise((resolve) => setTimeout(resolve, all.includes('PLAN-SLOW') ? 4000 : 600));
      if (all.includes('PLAN-FAIL-ONCE') && !planningFailed) { planningFailed = true; return response(reply([], 'error')); }
      if (all.includes('PLAN-STREAM-ERROR')) {
        const stream = createAssistantMessageEventStream();
        void (async () => {
          const tool = { type: 'toolCall' as const, id: 'streamed-route', name: 'submit_route', arguments: { stages: [
            { title: 'Tool basics: arguments, errors and output', units: [{ title: 'Arguments and input' }] },
          ] } };
          const partial = reply([{ type: 'thinking', thinking: 'Check needs.'.repeat(50) }, tool], 'pending');
          stream.push({ type: 'start', partial: reply([], 'pending') });
          stream.push({ type: 'thinking_start', contentIndex: 0, partial });
          for (const delta of 'Check needs.'.repeat(50)) stream.push({ type: 'thinking_delta', contentIndex: 0, delta, partial });
          // Like the real OpenAI-completions adapter, do not send thinking_end
          // before tool arguments; a later provider failure omits it entirely.
          stream.push({ type: 'toolcall_start', contentIndex: 1, partial });
          const json = JSON.stringify(tool.arguments);
          for (const delta of [json.slice(0, 10), json.slice(10, 40), json.slice(40)]) {
            await new Promise((resolve) => setTimeout(resolve, 800));
            stream.push({ type: 'toolcall_delta', contentIndex: 1, delta, partial });
          }
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 12_000);
            options?.signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
          });
          const reason = options?.signal?.aborted ? 'aborted' : 'error';
          stream.push({ type: 'error', reason, error: { ...partial, stopReason: reason, errorMessage: 'PRIVATE-PROVIDER-ERROR' } });
        })();
        return stream;
      }
    }
    if (adjustment && (text.includes('supplement proposal A') || text.includes('Refine from the original route'))) {
      const turn = context.messages.slice(context.messages.findLastIndex((message) => message.role === 'user') + 1);
      const calls = turn.flatMap((message) => message.role === 'assistant' ? message.content.filter((part) => part.type === 'toolCall') : []);
      if (turn.some((message) => message.role === 'toolResult' && message.isError)) throw new Error('Route review fixture tool failed');
      const source = context.messages.filter((message) => message.role === 'user').map((message) => typeof message.content === 'string'
        ? message.content : message.content.filter((part) => part.type === 'text').map((part) => part.text).join('')).find((text) => text.startsWith('<context'));
      const encoded = source?.match(/<source kind="route"[^>]*>(.*?)<\/source>/s)?.[1];
      if (!encoded) throw new Error('Review needs the applied route');
      const route = JSON.parse(encoded.replaceAll('&quot;', '"').replaceAll('&apos;', "'").replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')) as {
        content: { stages: { id: string; units: { id: string; title: string }[] }[] };
      };
      const revised = text.includes('Refine from the original route');
      if (!calls.length) return response(reply([{ type: 'toolCall', id: 'review-edit', name: revised ? 'update_route_unit' : 'add_route_unit',
        arguments: revised ? { unitId: route.content.stages[0]!.units[0]!.id, title: 'Argument input and boundary checks', summary: 'Read the arguments step by step and compare how empty input and several arguments are handled.' }
          : { stageId: route.content.stages[0]!.id, title: 'Unaccepted supplement A', summary: 'Exists only in proposal A', goals: ['Explain the supplementary boundary'], position: 1 },
      }], 'toolUse'));
      if (calls.length === 1) return response(reply([{ type: 'toolCall', id: 'review-submit', name: 'submit_route_proposal',
        arguments: { note: revised ? 'Refine from the original route - input boundaries, without reusing the rejected new unit.' : 'Proposal A: add a supplementary unit.' },
      }], 'toolUse'));
    }
    const next = routeReply(context.messages, { note: adjustment ? 'Boundary practice added after the adjustment' : 'Move from Python experience to command-line tools', stages: [{ title: 'Tool basics', units: [
      { title: 'Arguments and input', summary: 'Learn to read command-line arguments', goals: ['Can explain where arguments come from'] },
      { title: 'Errors and output', summary: 'Handle missing arguments', goals: ['Tell normal output from error output'] },
    ] }] }, adjustment);
    if (next) return response(next);
  }
  const stream = createAssistantMessageEventStream();
  const slow = text.includes('slow') || has('submit_evaluation');
  const chunks = slow ? ['Organizing step by step. ', 'First clarify the goal. ', 'Then check the basics. ', 'Finally confirm the schedule.'] : roadmap ? ['The route is organized, ', 'planning is being finished.']
    : has('submit_lesson') ? ['The lesson is organized.'] : has('submit_learning_conclusion') ? ['Arguments come from the caller. ', 'You can adopt the conclusion below or keep discussing edge cases.'] : ['I have organized your background. ', 'The requirement draft is updated; please check the summary on the right.'];
  void (async () => {
    let accumulated = '';
    stream.push({ type: 'start', partial: reply([], 'pending') });
    stream.push({ type: 'text_start', contentIndex: 0, partial: reply([{ type: 'text', text: '' }], 'pending') });
    for (const chunk of chunks) {
      await new Promise((resolve) => setTimeout(resolve, roadmap ? all.includes('PLAN-SLOW') ? 2500 : 600 : text.includes('delayed summary') ? 2000 : slow ? 1400 : 200));
      if (options?.signal?.aborted) { stream.push({ type: 'error', reason: 'aborted', error: reply([{ type: 'text', text: accumulated }], 'aborted') }); return; }
      accumulated += chunk;
      stream.push({ type: 'text_delta', contentIndex: 0, delta: chunk, partial: reply([{ type: 'text', text: accumulated }], 'pending') });
    }
    const message = reply([{ type: 'text', text: accumulated }]);
    stream.push({ type: 'text_end', contentIndex: 0, content: accumulated, partial: message });
    stream.push({ type: 'done', reason: 'stop', message });
  })();
  return stream;
};

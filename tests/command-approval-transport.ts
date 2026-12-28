import type { StreamFn } from '../apps/server/node_modules/@earendil-works/pi-agent-core/dist/index.js';
import { reply, response } from '../apps/server/src/agents/test-support.js';
import { agentTransport } from './agent-transport.js';

// Deterministic provider for command-approval.spec.ts. Messages without the marker fall through to the shared transport.
export const commandApprovalTransport: StreamFn = async (model, context, options) => {
  const user = [...context.messages].reverse().find((m) => m.role === 'user');
  if (!JSON.stringify(user?.content).includes('COMMAND-APPROVAL')) return agentTransport(model, context, options);
  const last = context.messages.at(-1);
  if (last?.role === 'toolResult') {
    const output = last.content.map((part) => part.type === 'text' ? part.text : '').join('');
    return response(reply([{ type: 'text', text: `The command result was: ${output}` }]));
  }
  // A command padded with blank lines: its last line must still be visible to the learner before Confirm.
  if (JSON.stringify(user?.content).includes('COMMAND-APPROVAL-LONG'))
    return response(reply([{ type: 'toolCall', id: 'approval-long', name: 'bash',
      arguments: { command: `echo first-line${'\n'.repeat(40)}echo LAST-LINE-VISIBLE`, reason: 'Run the checks' } }], 'toolUse'));
  return response(reply([{ type: 'toolCall', id: 'approval-command', name: 'bash',
    arguments: { command: 'echo approved > approval-marker.txt; echo RAN-AFTER-APPROVAL', reason: 'Write the approval marker file' } }], 'toolUse'));
};

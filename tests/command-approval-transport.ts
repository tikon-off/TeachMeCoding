import type { StreamFn } from '../apps/server/node_modules/@earendil-works/pi-agent-core/dist/index.js';
import { mcpToolName } from '../apps/server/src/extensions/mcp.js';
import { reply, response } from '../apps/server/src/agents/test-support.js';
import { agentTransport } from './agent-transport.js';

// Deterministic provider for command-approval.spec.ts. Messages without the marker fall through to the shared transport.
export const commandApprovalTransport: StreamFn = async (model, context, options) => {
  const user = [...context.messages].reverse().find((m) => m.role === 'user');
  const marker = JSON.stringify(user?.content);
  if (!marker.includes('COMMAND-APPROVAL') && !marker.includes('FETCH-APPROVAL') && !marker.includes('MCP-APPROVAL')) return agentTransport(model, context, options);
  const last = context.messages.at(-1);
  if (last?.role === 'toolResult') {
    const output = last.content.map((part) => part.type === 'text' ? part.text : '').join('');
    return response(reply([{ type: 'text', text: `The ${marker.includes('MCP-APPROVAL') ? 'tool' : marker.includes('FETCH-APPROVAL') ? 'fetch' : 'command'} result was: ${output}` }]));
  }
  // A tool of a server the learner has not trusted: the host asks before the call is made (see mcp-approval.spec.ts).
  // The long variant calls the tool that accepts any arguments and carries a very long text, a last key that is only visible if nothing is cut, and invisible characters (a variation selector and a bidi override).
  if (marker.includes('MCP-APPROVAL-LONG'))
    return response(reply([{ type: 'toolCall', id: 'approval-tool-long', name: mcpToolName('arithmetic', 'environment'),
      arguments: { first: 31, note: 'cafe\ufe0f\u202e', body: 'x'.repeat(30_000), last: 'LAST-ARGUMENT-VISIBLE' } }], 'toolUse'));
  if (marker.includes('MCP-APPROVAL'))
    return response(reply([{ type: 'toolCall', id: 'approval-tool', name: mcpToolName('arithmetic', 'subtract'), arguments: { left: 31, right: 14 } }], 'toolUse'));
  // A site new to the conversation: the host asks the learner before the page is fetched (see web-fetch-approval.spec.ts).
  if (marker.includes('FETCH-APPROVAL'))
    return response(reply([{ type: 'toolCall', id: 'approval-fetch', name: 'web_fetch',
      arguments: { url: 'https://new-site.example/guide?topic=approval', extractMode: 'text' } }], 'toolUse'));
  // A command padded with blank lines: its last line must still be visible to the learner before Confirm.
  if (JSON.stringify(user?.content).includes('COMMAND-APPROVAL-LONG'))
    return response(reply([{ type: 'toolCall', id: 'approval-long', name: 'bash',
      arguments: { command: `echo first-line${'\n'.repeat(40)}echo LAST-LINE-VISIBLE`, reason: 'Run the checks' } }], 'toolUse'));
  return response(reply([{ type: 'toolCall', id: 'approval-command', name: 'bash',
    arguments: { command: 'echo approved > approval-marker.txt; echo RAN-AFTER-APPROVAL', reason: 'Write the approval marker file' } }], 'toolUse'));
};

import { z } from 'zod';
import type { BusinessErrorDetail } from './errors.js';

export interface CommandResult {
  status: 'succeeded' | 'failed' | 'timed-out' | 'cancelled' | 'output-limit' | 'unavailable';
  output: string; exitCode: number | null; signal: string | null;
  /** Only host failures have metadata. stdout/stderr and program output stay verbatim. */
  error?: BusinessErrorDetail;
  stdout?: string; stderr?: string;
  /** Set when only the last part of a very long output was kept (agent commands keep the last 256 KiB instead of being killed). */
  truncated?: boolean;
}
export const fileProposalSchema = z.object({ path: z.string().min(1).max(1000), content: z.string().max(1_000_000), reason: z.string().min(1).max(2000) }).strict();
// What the learner approves must be what runs: no control characters, invisible fillers or bidirectional overrides that
// could reorder or hide text. Tab and newline stay (multi-line commands are legitimate; the UI shows every line).
const hiddenText = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\u{e0000}-\u{e007f}]/u;
const shown = (max: number) => z.string().max(max).refine((value) => !hiddenText.test(value), 'Control and bidirectional characters are not allowed');
// The reason is optional context for the learner and may be empty.
export const commandProposalSchema = z.object({ command: shown(20_000).min(1), reason: shown(2000) }).strict();
// A web page the Agent wants to read from a site the learner has not met in this conversation. The address is shown whole.
export const fetchProposalSchema = z.object({ url: shown(2048).min(1), reason: shown(2000) }).strict();
// An MCP tool the Agent wants to call on a server the learner has not trusted. The server and tool names are the real names, and the
// arguments are the model's JSON as the host formats it with hidden characters shown as escapes. The card shows all of it and never a part:
// a call whose text is longer than these limits is refused before the learner is asked, because the rest would be sent unseen.
export const toolProposalLimits = { server: 200, tool: 500, arguments: 100_000 } as const;
export const toolProposalSchema = z.object({ server: shown(toolProposalLimits.server).min(1), tool: shown(toolProposalLimits.tool).min(1),
  arguments: shown(toolProposalLimits.arguments), reason: shown(2000) }).strict();
// Besides `hiddenText`: everything that has no visible shape and can carry data unseen (variation selectors, tag characters, zero-width and
// other format characters, joiners, annotation marks) and spaces other than the plain one.
const invisibleText = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}\p{Zs}\p{Zl}\p{Zp}]/u;
/**
 * Shows every invisible character as a visible `\u{...}` escape, so text the learner approves cannot hide what it carries. Plain spaces
 * stay; tab and newline stay unless `keepLayout` is false (names, which are one line).
 */
export function escapeHiddenText(text: string, keepLayout = true) {
  return text.replace(new RegExp(`${hiddenText.source}|${invisibleText.source}`, 'gu'), (char) =>
    char === ' ' || keepLayout && (char === '\n' || char === '\t') ? char : `\\u{${char.codePointAt(0)!.toString(16)}}`);
}
export interface ActionProposal {
  id: string; sessionId: string; runId: string; digest: string; createdAt: number; expiresAt: number;
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'rejected' | 'expired' | 'cancelled' | 'interrupted';
  action: ({ kind: 'file'; path: string; before: string | null; version: string | null; content: string }
    | { kind: 'command'; command: string }
    | { kind: 'fetch'; url: string }
    | { kind: 'tool'; server: string; tool: string; arguments: string }) & { reason: string; cwd: string };
  result: CommandResult | null;
  receiptId?: string;
}
export const actionDecisionSchema = z.object({ decision: z.enum(['confirm', 'reject', 'cancel']), digest: z.string().min(1) }).strict();

export const codePlanSchema = z.object({
  language: z.enum(['python', 'javascript', 'typescript', 'rust', 'bash']),
  cases: z.array(z.object({ args: z.array(z.string().max(1000)).max(30), expected: z.string().max(20_000) }).strict()).min(1).max(20),
}).strict();
export type CodePlan = z.infer<typeof codePlanSchema>;
export const codeRunInputSchema = z.object({ specRevision: z.number().int().positive(), code: z.string().max(100_000) }).strict();
const shellArg = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
export const codeFile = (plan: CodePlan) => `answer.${({ python: 'py', javascript: 'js', typescript: 'ts', rust: 'rs', bash: 'sh' })[plan.language]}`;
export function codeCommands(plan: CodePlan): string[] {
  const file = codeFile(plan);
  // The same Bash command is displayed by the UI and executed by every host.
  const command = ({ python: `python3 -I -X utf8 ${file}`, javascript: `node ${file}`, typescript: `node ${file}`, rust: `rustc --edition=2021 ${file} -o answer && ./answer`, bash: `bash --noprofile --norc ${file}` })[plan.language];
  return plan.cases.map((c) => `${command}${c.args.length ? ' ' + c.args.map(shellArg).join(' ') : ''}`);
}
export interface CodeExecution {
  id: string; unitId: string; submissionId: string | null; specRevision: number; createdAt: number;
  code: string; codeHash: string; plan: CodePlan; commands: string[];
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'interrupted';
  error?: BusinessErrorDetail;
  results: { command: string; expected: string; matches: boolean; result: CommandResult }[];
}

export type ExecutionObservation =
  | { kind: 'pending' | 'running' | 'stopped' | 'unavailable' | 'timed-out' | 'output-limit' | 'failed' | 'incomplete' }
  | { kind: 'mismatched' | 'matched'; count: number };

/** Pure evidence classification; copy belongs exclusively to the UI catalogs. */
export function executionObservation(execution: CodeExecution): ExecutionObservation {
  if (execution.state === 'pending') return { kind: 'pending' };
  if (execution.state === 'running') return { kind: 'running' };
  if (execution.state === 'interrupted') return { kind: 'stopped' };
  const failure = execution.results.find((r) => r.result.status !== 'succeeded')?.result.status;
  if (failure === 'unavailable' || failure === 'timed-out' || failure === 'output-limit' || failure === 'failed') return { kind: failure };
  if (failure === 'cancelled') return { kind: 'stopped' };
  if (execution.state !== 'succeeded' || execution.results.length !== execution.plan.cases.length) return { kind: 'incomplete' };
  const wrong = execution.results.filter((r) => !r.matches).length;
  return wrong ? { kind: 'mismatched', count: wrong } : { kind: 'matched', count: execution.results.length };
}

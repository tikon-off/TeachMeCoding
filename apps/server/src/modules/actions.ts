import { randomUUID } from 'node:crypto';
import { actionDecisionSchema, commandProposalSchema, fetchProposalSchema, fileProposalSchema, idSchema, toolProposalSchema, type ActionProposal, type CommandResult } from '@remind-me-how-to-code/contracts';
import { hash } from '../agents/context.js';
import { BusinessError, type Learning } from './learning.js';
import type { Projects } from './projects.js';
import { agentCommandLimits, runCommand } from '../runtime/commands.js';

/**
 * Agent file proposals may not touch Git's own directory: `.git/config` can name programs (core.fsmonitor, diff.external,
 * aliases) that Git runs later. Case-insensitive because macOS and Windows file systems are, and checked on every segment,
 * so `./a/../.git/hooks/x` is refused too.
 */
const touchesGitDirectory = (path: string) => path.split(/[\\/]/).some((part) => part.trim().replace(/[. ]+$/, '').toLowerCase() === '.git');
/**
 * Invisible and control characters are refused in agent paths: some file systems (HFS+) ignore default-ignorable code points
 * when comparing names, so `.g\u200cit/config` opens `.git/config`; and the learner could not see them in the path anyway.
 */
const hiddenPathCharacter = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/u;
const unsafeAgentPath = (path: string) => hiddenPathCharacter.test(path) || touchesGitDirectory(path);

export class Actions {
  private live = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private waiters = new Map<string, Set<() => void>>();
  private closing = false;
  constructor(private learning: Learning, private projects: Projects) {}
  prepare(space: string, session: string, run: string, kind: 'file' | 'command' | 'fetch' | 'tool', raw: unknown): ActionProposal {
    const cwd = this.projects.root(space);
    let action: ActionProposal['action'];
    if (kind === 'file') {
      const value = fileProposalSchema.parse(raw);
      if (unsafeAgentPath(value.path)) throw new BusinessError(422, { code: 'PROJECT_UNSAFE_PATH' });
      let before: ReturnType<Projects['read']> | null;
      try { before = this.projects.read(space, value.path); }
      catch (e) { if (!(e instanceof BusinessError) || e.status !== 404) throw e; before = null; }
      action = { kind, ...value, cwd, before: before?.content ?? null, version: before?.version ?? null };
    } else if (kind === 'fetch') {
      // Nothing to preview or fence: the learner approves the address, and the host fetches it afterwards.
      action = { kind, ...fetchProposalSchema.parse(raw), cwd };
    } else if (kind === 'tool') {
      // Nothing to preview: the learner approves the call, and the host makes it afterwards.
      action = { kind, ...toolProposalSchema.parse(raw), cwd };
    } else {
      const value = commandProposalSchema.parse(raw);
      // No project fence: the learner approves the exact command text, and editing a file while waiting must not void that approval.
      action = { kind, ...value, cwd };
    }
    const createdAt = Date.now(), expiresAt = createdAt + 30 * 60_000;
    return { id: randomUUID(), sessionId: session, runId: run, digest: hash({ action, expiresAt }), action, createdAt, expiresAt, state: 'pending', result: null };
  }
  save(space: string, proposal: ActionProposal) {
    this.learning.db.prepare('INSERT INTO action_proposals VALUES (?,?,?,?,?)').run(space, proposal.id, proposal.sessionId, proposal.runId, JSON.stringify(proposal));
  }
  list(space: string, session: string): ActionProposal[] {
    this.learning.session(space, session);
    const rows = this.learning.db.prepare('SELECT value FROM action_proposals WHERE space_id=? AND session_id=? ORDER BY rowid').all(space, session) as { value: string }[];
    return rows.map(({ value }) => { const p = JSON.parse(value) as ActionProposal; return p.state === 'pending' && p.expiresAt <= Date.now() ? { ...p, state: 'expired' } : p; });
  }
  get(space: string, id: string): ActionProposal {
    idSchema.parse(space); idSchema.parse(id);
    const row = this.learning.db.prepare('SELECT value FROM action_proposals WHERE space_id=? AND id=?').get(space, id) as { value: string } | undefined;
    if (!row) throw new BusinessError(404, { code: 'ACTION_PROPOSAL_NOT_FOUND' });
    return JSON.parse(row.value);
  }
  private update(space: string, proposal: ActionProposal) {
    this.learning.db.prepare('UPDATE action_proposals SET value=? WHERE space_id=? AND id=?').run(JSON.stringify(proposal), space, proposal.id);
  }
  private finish(space: string, p: ActionProposal, state: ActionProposal['state'], result: CommandResult | null) {
    this.learning.db.transaction(() => {
      const receiptId = randomUUID();
      this.update(space, { ...p, state, result, receiptId });
      this.learning.db.prepare("INSERT INTO messages VALUES (?,?,?,'agent','',NULL,?)").run(space, p.sessionId, receiptId, Date.now());
    })();
    for (const wake of [...this.waiters.get(p.id) ?? []]) wake();
  }
  /**
   * Resolves with the proposal once it is no longer pending or running, however that happened:
   * the learner decided, it expired, or the run's signal aborted (a pending proposal is then cancelled).
   * The decision itself only ever arrives through `decide`, never through the waiting caller.
   */
  async settled(space: string, id: string, signal: AbortSignal): Promise<ActionProposal> {
    for (;;) {
      const p = this.get(space, id);
      if (p.state !== 'pending' && p.state !== 'running') return p;
      if (signal.aborted) {
        if (p.state === 'pending') this.finish(space, p, 'cancelled', null);
        else this.live.get(id)?.controller.abort();
        await this.idle(id);
        return this.get(space, id);
      }
      if (p.state === 'pending' && p.expiresAt <= Date.now()) { this.finish(space, p, 'expired', null); continue; }
      await new Promise<void>((resolve) => {
        const timer = p.state === 'pending' ? setTimeout(() => wake(), Math.max(0, p.expiresAt - Date.now())) : undefined;
        const wake = () => { clearTimeout(timer); signal.removeEventListener('abort', wake); this.waiters.get(id)?.delete(wake); resolve(); };
        signal.addEventListener('abort', wake, { once: true });
        (this.waiters.get(id) ?? this.waiters.set(id, new Set()).get(id)!).add(wake);
      });
    }
  }
  decide(space: string, id: string, raw: unknown): ActionProposal {
    const input = actionDecisionSchema.parse(raw), p = this.get(space, id);
    if (input.digest !== p.digest) throw new BusinessError(409, { code: 'ACTION_DIGEST_MISMATCH' });
    if (input.decision === 'cancel' && p.state === 'running') { this.live.get(id)?.controller.abort(); return this.get(space, id); }
    if (p.state !== 'pending') return p; // Any retry or competing decision is inert.
    if (this.closing) throw new BusinessError(503, { code: 'SERVICE_CLOSING' });
    if (p.expiresAt <= Date.now()) { this.finish(space, p, 'expired', null); return this.get(space, id); }
    if (input.decision !== 'confirm') { this.finish(space, p, input.decision === 'reject' ? 'rejected' : 'cancelled', null); return this.get(space, id); }
    // Approving a site or an MCP call changes no files and starts no program here: it only lets the waiting run go on with that one request.
    if (p.action.kind === 'fetch' || p.action.kind === 'tool') { this.finish(space, p, 'succeeded', { status: 'succeeded', output: '', exitCode: null, signal: null }); return this.get(space, id); }
    if (this.learning.db.prepare("SELECT 1 FROM action_proposals WHERE space_id=? AND json_extract(value,'$.state')='running'").get(space)) throw new BusinessError(409, { code: 'LOCAL_ACTION_RUNNING' });
    try {
      if (p.action.cwd !== this.projects.root(space)) throw new BusinessError(409, { code: 'ACTION_DIRECTORY_CHANGED' });
      if (p.action.kind === 'file') {
        const path = p.action.path;
        if (unsafeAgentPath(path)) throw new BusinessError(422, { code: 'PROJECT_UNSAFE_PATH' });
        const current = this.projects.tree(space).find((e) => e.path === path);
        if (p.action.version === null ? !!current : !current || this.projects.read(space, p.action.path).version !== p.action.version) throw new BusinessError(409, { code: 'ACTION_FILE_CHANGED' });
      }
    } catch (error) {
      this.finish(space, p, 'expired', null);
      throw error;
    }
    // Commit the claim before any side effect. Unknown crash outcomes are never replayed.
    this.update(space, { ...p, state: 'running' });
    const controller = new AbortController();
    const done = Promise.resolve().then(async () => {
      let result: CommandResult;
      try {
        if (controller.signal.aborted) result = { status: 'cancelled', output: '', exitCode: null, signal: null };
        else if (p.action.kind === 'command') result = await runCommand(p.action.command, p.action.cwd, controller.signal, agentCommandLimits);
        else if (p.action.kind === 'file') {
          if (p.action.version === null) this.projects.newFile(space, p.action.path, p.action.content);
          else this.projects.save(space, { path: p.action.path, version: p.action.version, content: p.action.content });
          result = { status: 'succeeded', output: '', exitCode: 0, signal: null };
        } else result = { status: 'failed', output: '', exitCode: null, signal: null };
      } catch (error) { result = { status: 'failed', output: '',
        error: error instanceof BusinessError ? error.detail : { code: 'LOCAL_ACTION_FAILED' }, exitCode: null, signal: null }; }
      this.finish(space, p, result.status === 'succeeded' ? 'succeeded' : result.status === 'cancelled' ? 'cancelled' : 'failed', result);
    }).finally(() => this.live.delete(id));
    this.live.set(id, { controller, done });
    return this.get(space, id);
  }
  async idle(id: string) { await this.live.get(id)?.done; }
  async close() { this.closing = true; for (const e of this.live.values()) e.controller.abort(); await Promise.all([...this.live.values()].map((e) => e.done)); }
}

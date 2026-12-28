import { lstatSync, readlinkSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, parse, resolve } from 'node:path';

/**
 * Where the Agent may read files without asking the learner: the learner's project folder plus the few
 * folders it legitimately needs (uploaded Library documents, enabled Skills, this run's saved command output).
 *
 * Paths are resolved the way the operating system resolves them: symbolic links are followed one component at
 * a time and `..` applies to the real parent folder, so `link/../x` cannot be mistaken for a path inside the
 * project. Membership is decided by file identity (device and inode of the folder itself or one of its
 * parents), not by comparing text, so upper/lower case variants on case-insensitive file systems, `/var` against
 * `/private/var` and any other alias of the same folder all give the same answer.
 *
 * The scope covers what the Agent reads on its own. A command the learner approved in the interface is the
 * learner's decision and is not limited here.
 */
export interface ReadScope {
  /** The physical path that `input` names, or a `ReadScopeError` when it lies outside the allowed folders. */
  resolve(input: string): string;
  /** The same test without throwing, for arguments of shell commands. */
  allows(input: string): boolean;
}

/** The model-facing message says what to do next: it is shown to the model as the tool's error. */
export class ReadScopeError extends Error {
  constructor(input: string, project: string) {
    super(`Cannot read "${input.slice(0, 200)}": it is outside the learner's project folder (${project}). `
      + 'Reading is limited to the project folder, uploaded Library documents and enabled Skills. '
      + 'If the file is really needed, run a command such as `cat <path>` with bash (the learner is asked to approve it), or ask the learner to copy the file into the project folder and read it from there.');
    this.name = 'ReadScopeError';
  }
}

const separators = process.platform === 'win32' ? /[\\/]+/ : /\/+/;
const maxLinks = 40;

const expandHome = (input: string) => input === '~' ? homedir() : input.startsWith('~/') ? join(homedir(), input.slice(2)) : input;

/**
 * Follows `input` from `base` (an absolute path with no links in it) like the kernel does. Components that do
 * not exist are kept as written, so a path that is not there yet still resolves to where it would be.
 */
export function physicalPath(base: string, input: string): string {
  let current = isAbsolute(input) ? parse(input).root : base, links = 0;
  const queue = input.split(separators);
  for (let part = queue.shift(); part !== undefined; part = queue.shift()) {
    if (!part || part === '.') continue;
    if (part === '..') { current = dirname(current); continue; }
    const next = join(current, part);
    let info;
    try { info = lstatSync(next); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return resolve(next, ...queue);
      throw error;
    }
    if (!info.isSymbolicLink()) { current = next; continue; }
    if (++links > maxLinks) throw Object.assign(new Error('Too many symbolic links'), { code: 'ELOOP' });
    const target = readlinkSync(next);
    if (isAbsolute(target)) current = parse(target).root;
    queue.unshift(...target.split(separators));
  }
  return current;
}

const identity = (path: string) => {
  const info = statSync(path, { bigint: true, throwIfNoEntry: false });
  return info ? `${info.dev}:${info.ino}` : undefined;
};

/**
 * @param project The project folder; resolved when first needed, so assembling tools never touches it.
 * @param extra Further allowed folders or single files, asked again for every check because Skills and the
 *   run's output folder change while the app runs. Missing entries are ignored.
 */
export function createReadScope(project: () => string, extra: () => readonly (string | undefined)[] = () => []): ReadScope {
  const root = () => physicalPath(parse(resolve(project())).root, resolve(project()));
  const inside = (physical: string, base: string) => {
    const allowed = new Set([base, ...extra().filter((path): path is string => !!path)].map(identity).filter(Boolean));
    // The nearest existing path first: a file that is not there yet is judged by its folder.
    for (let path = physical; ; path = dirname(path)) {
      const id = identity(path);
      if (id && allowed.has(id)) return true;
      if (dirname(path) === path) return false;
    }
  };
  const decide = (input: string) => {
    const base = root(), physical = physicalPath(base, expandHome(input));
    return { base, physical, ok: inside(physical, base) };
  };
  return {
    resolve(input) {
      let result;
      try { result = decide(input); } catch { throw new ReadScopeError(input, resolve(project())); }
      if (!result.ok) throw new ReadScopeError(input, result.base);
      return result.physical;
    },
    allows(input) {
      try { return decide(input).ok; } catch { return false; }
    },
  };
}

/** The part of the file system an enabled Skill may read: its own folder, or just the file when it sits loose in a shared folder. */
export const skillRoot = (skill: { filePath: string; baseDir: string }) => basename(skill.filePath) === 'SKILL.md' ? skill.baseDir : skill.filePath;

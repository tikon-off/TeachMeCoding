/**
 * Decides whether an agent shell command may run without asking the learner.
 *
 * The rule is deliberately a small allowlist plus a strict reader, not a
 * blocklist: a command is "read-only" only when every character, word, option
 * and value is recognised. Anything unfamiliar (shell operators, expansions,
 * redirections, unknown programs or options, non-ASCII text) is not read-only
 * and needs the learner's approval. The function never throws and never
 * executes anything.
 *
 * Allowlisted programs cannot write files or reach the network. They can still
 * read what they are pointed at, so with a path check (`allowed`) every operand
 * that names a path must lie inside the folders the Agent may read; a command
 * that points anywhere else needs the learner's approval, like any other.
 * Operands are checked as paths even when they might be a search pattern
 * (`grep -r a/b src`): a false alarm costs one approval, a miss costs a secret.
 */

const maxLength = 2000;
// Words made only of these characters are never expanded or split by Bash:
// no `$`, backticks, quotes, backslashes, globs, braces or operators. `~` is
// only safe when it does not start a word (`HEAD~1`, but not `~root`).
const bare = /^[A-Za-z0-9_@+=:,./^~-]+$/;
const quotedSingle = /^[\x20-\x26\x28-\x7e]*$/; // printable ASCII without `'`
const quotedDouble = /^[\x20\x23\x25-\x5b\x5d-\x5f\x61-\x7e]*$/; // printable ASCII without `"`, `$`, backtick, `\`, `!`

interface Word { value: string; quoted: boolean }

/** Split into words, or return null when anything is not understood with certainty. */
function words(command: string): Word[] | null {
  if (command.length > maxLength || !/^[\x20-\x7e]*$/.test(command)) return null; // ASCII only: no newlines, tabs, lookalikes.
  const result: Word[] = [];
  let index = 0;
  while (index < command.length) {
    if (command[index] === ' ') { index++; continue; }
    let end = index;
    const first = command[index]!;
    if (first === "'" || first === '"') {
      end = command.indexOf(first, index + 1);
      if (end < 0) return null;
      const value = command.slice(index + 1, end);
      if (!(first === "'" ? quotedSingle : quotedDouble).test(value)) return null;
      // A closing quote must end the word: `'a'b` and `'a'\''b'` are not understood.
      if (end + 1 < command.length && command[end + 1] !== ' ') return null;
      result.push({ value, quoted: true });
      index = end + 1;
      continue;
    }
    while (end < command.length && command[end] !== ' ') end++;
    const value = command.slice(index, end);
    if (!bare.test(value) || /(^|[=:])~/.test(value)) return null;
    result.push({ value, quoted: false });
    index = end;
  }
  return result;
}

const number = /^[0-9]{1,6}$/;
// Reading these never ends or reveals other processes; refuse them outright.
// Case-insensitive: macOS and Windows file systems open /DEV/zero too.
const specialPath = /(^|\/)(dev|proc|sys)\//i;

/** Option and operand rules for one program. Options not listed are refused. */
interface Rules {
  /** Single-letter flags that may be clustered, e.g. `-la`. */
  flags?: string;
  /** Options that take no value. */
  long?: string[];
  /** Options that take the next word, validated by the given pattern (short or long). */
  valued?: Record<string, RegExp>;
  /** `-5` style count shorthands. */
  numeric?: boolean;
  /** Maximum number of operands, and how many are required. */
  min?: number; max?: number;
  /** Operand check. Defaults to any word that does not look like an option. */
  operand?: (word: string) => boolean;
  /** The first operand is a search pattern, not a path (unless `--files` lists files instead). */
  pattern?: boolean;
}

/** Decides whether a word that names a path lies where the Agent may read. */
type Allowed = (path: string) => boolean;

const safeOperand = (word: string) => word.length > 0 && !specialPath.test(word);
const anyText = /^.{1,200}$/;

/** Parse the words after the program name against its rules. */
function accepts(args: Word[], rules: Rules, allowed: Allowed): boolean {
  const operands: string[] = [];
  let options = true, listsFiles = false;
  for (let i = 0; i < args.length; i++) {
    const { value } = args[i]!;
    if (options && value.startsWith('-') && value !== '-') {
      if (value === '--') { if (!rules.long?.includes('--')) return false; options = false; continue; }
      if (value.startsWith('--')) {
        if (value === '--files') listsFiles = true;
        if (rules.long?.includes(value)) continue;
        const name = value.split('=')[0]!, inline = value.includes('=') ? value.slice(value.indexOf('=') + 1) : undefined;
        const pattern = rules.valued?.[name];
        if (!pattern) return false;
        if (inline !== undefined) { if (!pattern.test(inline)) return false; continue; }
        const next = args[++i]?.value;
        if (next === undefined || !pattern.test(next)) return false;
        continue;
      }
      if (rules.numeric && /^-[0-9]{1,6}$/.test(value)) continue;
      // Clusters of flags, optionally ending with a flag that takes a value.
      const letters = value.slice(1);
      let ok = true;
      for (let k = 0; k < letters.length; k++) {
        const letter = letters[k]!;
        if (rules.flags?.includes(letter)) continue;
        const pattern = rules.valued?.[`-${letter}`];
        if (!pattern) { ok = false; break; }
        const attached = letters.slice(k + 1);
        if (attached) { if (!pattern.test(attached)) ok = false; }
        else { const next = args[++i]?.value; if (next === undefined || !pattern.test(next)) ok = false; }
        break;
      }
      if (!ok) return false;
      continue;
    }
    // An operand that starts with `-` here came from `--` or is a lone `-`: refuse.
    if (value.startsWith('-')) return false;
    if (!(rules.operand ?? safeOperand)(value)) return false;
    operands.push(value);
  }
  if (operands.length < (rules.min ?? 0) || operands.length > (rules.max ?? 50)) return false;
  return operands.slice(rules.pattern && !listsFiles ? 1 : 0).every(allowed);
}

const color = ['--color', '--colour'];
const programs: Record<string, Rules> = {
  pwd: { flags: 'LP', max: 0 },
  ls: { flags: 'aAlhR1trSdFpGc', long: ['--all', '--almost-all', '--human-readable', '--recursive', '--reverse', '--directory'] },
  cat: { flags: 'nbsA' },
  head: { flags: 'qv', numeric: true, valued: { '-n': number, '-c': number, '--lines': number, '--bytes': number } },
  // `tail -f` follows a file forever, so it is not offered.
  tail: { flags: 'qv', numeric: true, valued: { '-n': number, '-c': number, '--lines': number, '--bytes': number } },
  wc: { flags: 'lwcmL' },
  grep: { flags: 'inrlLcvwxsoqFEHhI', long: ['--ignore-case', '--line-number', '--recursive', '--files-with-matches', '--files-without-match', '--count', '--invert-match', '--word-regexp', '--line-regexp', '--fixed-strings', '--extended-regexp', '--no-filename', '--with-filename', '--only-matching', '--quiet', '--no-messages'],
    valued: { '-A': number, '-B': number, '-C': number, '--include': anyText, '--exclude': anyText, '--exclude-dir': anyText, '--color': /^(never|auto)$/ },
    min: 1, pattern: true, operand: (word) => word.length > 0 && !specialPath.test(word) },
  rg: { flags: 'inFlLcvwxsSHhu', long: ['--ignore-case', '--smart-case', '--line-number', '--files', '--files-with-matches', '--files-without-match', '--count', '--invert-match', '--word-regexp', '--fixed-strings', '--hidden', '--no-heading', '--no-ignore', '--no-messages', '--no-config', ...color],
    valued: { '-A': number, '-B': number, '-C': number, '-g': anyText, '--glob': anyText, '-t': /^[a-z0-9]{1,20}$/, '--type': /^[a-z0-9]{1,20}$/, '-m': number, '--max-count': number, '--max-depth': number },
    pattern: true, operand: (word) => word.length > 0 && !specialPath.test(word) },
};

/** `find` is read-only only with a fixed set of tests and no actions (-exec, -delete, -fprint ...). */
function readOnlyFind(args: Word[], allowed: Allowed): boolean {
  const tests = new Set(['-name', '-iname', '-path', '-ipath', '-type', '-size', '-mtime', '-maxdepth', '-mindepth', '-user', '-perm']);
  const flags = new Set(['-print', '-empty', '-not', '-readable', '-writable', '-executable']);
  let i = 0;
  for (; i < args.length && !args[i]!.value.startsWith('-'); i++) if (!safeOperand(args[i]!.value) || !allowed(args[i]!.value)) return false;
  for (; i < args.length; i++) {
    const word = args[i]!.value;
    if (flags.has(word)) continue;
    if (!tests.has(word)) return false;
    const value = args[++i]?.value;
    if (value === undefined || value.length > 200) return false;
    if (word === '-type' && !/^[bcdflps]$/.test(value)) return false;
    if (word === '-maxdepth' || word === '-mindepth') { if (!number.test(value)) return false; }
  }
  return true;
}

const gitRules: Record<string, Rules> = {
  status: { flags: 'sb', long: ['--short', '--branch', '--porcelain', '--ignored'] },
  log: { flags: 'p', numeric: true, long: ['--oneline', '--graph', '--decorate', '--stat', '--name-only', '--name-status', '--no-color', '--shortstat', '--numstat', '--all', '--abbrev-commit', '--reverse', '--'],
    valued: { '-n': number, '--max-count': number, '--since': anyText, '--until': anyText, '--author': anyText, '--grep': anyText } },
  diff: { flags: 'p', long: ['--stat', '--name-only', '--name-status', '--cached', '--staged', '--no-color', '--shortstat', '--numstat', '--'] },
  show: { flags: 's', long: ['--stat', '--name-only', '--name-status', '--no-color', '--oneline', '--shortstat', '--numstat', '--'] },
};
const revision = (word: string) => /^[A-Za-z0-9_@+=:,./^-][A-Za-z0-9_@+=:,./^~-]*$/.test(word) && !specialPath.test(word);
for (const rules of Object.values(gitRules)) rules.operand = revision;

/** Programs that only print a version when called with exactly `--version`. */
// Version managers that fetch toolchains on demand (rustup shims behind cargo/rustc, corepack behind pnpm/yarn) are left out.
const versionOnly = new Set(['node', 'npm', 'python', 'python3', 'pip', 'pip3', 'git', 'bash', 'java', 'ruby']);

/**
 * True only for a single simple command from the read-only allowlist. Anything
 * with operators, expansions, redirections, unknown programs or options, or
 * characters outside printable ASCII returns false. `allowed` is asked about
 * each operand that names a path; the default allows every path, so callers
 * that run the command must pass the Agent's read scope.
 */
export function isReadOnlyCommand(command: string, allowed: Allowed = () => true): boolean {
  const parts = words(command);
  if (!parts?.length) return false;
  const [program, ...args] = parts;
  // The program must be a bare, unquoted name from the allowlist (no paths, no env assignments).
  if (program!.quoted || !/^[a-z0-9]+$/.test(program!.value)) return false;
  const name = program!.value;
  if (versionOnly.has(name) && args.length === 1 && !args[0]!.quoted && args[0]!.value === '--version') return true;
  if (name === 'find') return readOnlyFind(args, allowed);
  if (name === 'git') {
    const sub = args[0];
    // Own keys only: `constructor` or `valueOf` must not match Object.prototype, and git resolves aliases case-insensitively.
    if (!sub || sub.quoted || !/^[a-z][a-z-]*$/.test(sub.value) || !Object.hasOwn(gitRules, sub.value)) return false;
    return accepts(args.slice(1), gitRules[sub.value]!, allowed);
  }
  if (!Object.hasOwn(programs, name)) return false;
  return accepts(args, programs[name]!, allowed);
}

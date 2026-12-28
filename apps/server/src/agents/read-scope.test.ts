import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { isReadOnlyCommand } from './command-policy.js';
import { createReadScope, ReadScopeError, skillRoot } from './read-scope.js';
import { readTools } from './read-tools.js';

// Layout: <root>/project is the learner's project; everything else beside it is outside.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'rmhtc-scope-')), project = join(root, 'project');
  for (const folder of ['project/sub', 'project-evil', 'outside', 'library', 'skills/one', 'skills/loose'])
    mkdirSync(join(root, folder), { recursive: true });
  const write = (path: string, text: string) => writeFileSync(join(root, path), text);
  write('project/a.txt', 'inside'); write('project/sub/b.txt', 'inside too'); write('project-evil/x.txt', 'sibling with the same prefix');
  write('secret.txt', 'SYNTHETIC-SECRET'); write('outside/c.txt', 'outside'); write('library/doc.txt', 'library document');
  write('skills/one/SKILL.md', 'skill'); write('skills/one/helper.txt', 'helper'); write('skills/loose/loose.md', 'loose skill'); write('skills/loose/other.txt', 'not part of the skill');
  symlinkSync(join(root, 'secret.txt'), join(project, 'link-file')); // absolute link out
  symlinkSync('../outside', join(project, 'link-dir')); // relative link out
  symlinkSync('sub/b.txt', join(project, 'link-inside')); // link that stays inside
  symlinkSync('loop-b', join(project, 'loop-a')); symlinkSync('loop-a', join(project, 'loop-b'));
  return { root, project, scope: createReadScope(() => project), cleanup: () => rmSync(root, { recursive: true, force: true }) };
}
const swapCase = (text: string) => [...text].map((c) => c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()).join('');
const caseInsensitive = (path: string) => {
  try { return swapCase(basename(path)) !== basename(path) && statSync(join(dirname(path), swapCase(basename(path)))).ino === statSync(path).ino; }
  catch { return false; }
};

test('read scope: the project is readable; absolute, parent, home and symlink escapes are not', () => {
  const { root, project, scope, cleanup } = fixture();
  try {
    const inside = realpathSync(join(project, 'a.txt'));
    for (const path of ['a.txt', './a.txt', 'sub/../a.txt', join(project, 'a.txt'), join(realpathSync(project), 'a.txt'), '.', 'missing.txt', 'new/dir/missing.txt', 'link-inside'])
      assert.equal(scope.allows(path), true, path);
    assert.equal(scope.resolve('sub/../a.txt'), inside);
    assert.equal(scope.resolve('link-inside'), realpathSync(join(project, 'sub/b.txt')), 'a link inside the project resolves to its target');
    const escapes = ['../secret.txt', '..', '../project-evil/x.txt', join(root, 'secret.txt'), '/etc/hosts', '/', '~', '~/.ssh/id_rsa', `${homedir()}/.ssh/id_rsa`,
      'link-file', 'link-dir', 'link-dir/c.txt', 'link-dir/../secret.txt', 'sub/../../secret.txt', '../project/../secret.txt', '../outside/missing', '/etc/does-not-exist'];
    for (const path of escapes) {
      assert.equal(scope.allows(path), false, path);
      assert.throws(() => scope.resolve(path), (error) => error instanceof ReadScopeError && /copy the file into the project folder/.test(error.message), path);
    }
    // `..` applies to the real parent of a link, not to the project folder that holds the link.
    assert.equal(scope.allows('link-dir/..'), false);
    // A sibling whose name starts with the project's name is not the project.
    assert.equal(scope.allows(join(root, 'project-evil', 'x.txt')), false);
    // Loops never resolve; they are refused, not followed forever.
    assert.equal(scope.allows('loop-a'), false); assert.equal(scope.allows('loop-a/x'), false);
  } finally { cleanup(); }
});

test('read scope: upper and lower case variants of the same path give the same answer', () => {
  const { root, project, scope, cleanup } = fixture();
  try {
    const sensitive = !caseInsensitive(project);
    const variant = join(dirname(project), swapCase(basename(project)), 'a.txt');
    // On a case-insensitive file system (the macOS default) this is the project file; elsewhere it does not exist, so it is not inside.
    assert.equal(scope.allows(variant), !sensitive, `case ${sensitive ? '' : 'in'}sensitive file system`);
    // Whatever the file system does, a case variant of an outside file is never allowed.
    assert.equal(scope.allows(join(root, swapCase('secret.txt'))), false);
    assert.equal(scope.allows(swapCase(join(root, 'secret.txt'))), false);
    assert.equal(scope.allows(join(dirname(project), swapCase(basename(project)), '..', 'secret.txt')), false);
    assert.equal(scope.allows(swapCase('/etc/hosts')), false);
  } finally { cleanup(); }
});

test('read scope: Library documents, enabled Skills and the run output folder are readable; their neighbours are not', () => {
  const { root, project, cleanup } = fixture();
  try {
    const skills = [{ filePath: join(root, 'skills/one/SKILL.md'), baseDir: join(root, 'skills/one') }, { filePath: join(root, 'skills/loose/loose.md'), baseDir: join(root, 'skills/loose') }];
    const scope = createReadScope(() => project, () => [join(root, 'library'), undefined, join(root, 'run-output-not-created-yet'), ...skills.map(skillRoot)]);
    for (const path of ['library/doc.txt', 'skills/one/SKILL.md', 'skills/one/helper.txt', 'skills/loose/loose.md'].map((p) => join(root, p)))
      assert.equal(scope.allows(path), true, path);
    for (const path of ['skills/loose/other.txt', 'skills/loose', 'skills', 'secret.txt', 'outside/c.txt'].map((p) => join(root, p)))
      assert.equal(scope.allows(path), false, path);
    assert.equal(skillRoot(skills[0]!), skills[0]!.baseDir); assert.equal(skillRoot(skills[1]!), skills[1]!.filePath);
    // A folder that does not exist yet allows nothing until it exists (the run's output folder is made when the run starts).
    const output = join(root, 'run-output-not-created-yet', 'pi-bash.log');
    assert.equal(scope.allows(output), false);
    mkdirSync(join(root, 'run-output-not-created-yet')); assert.equal(scope.allows(output), true);
    // The same extra folders are asked again for every check.
    let extra = [join(root, 'outside')];
    const changing = createReadScope(() => project, () => extra);
    assert.equal(changing.allows(join(root, 'outside/c.txt')), true); extra = [];
    assert.equal(changing.allows(join(root, 'outside/c.txt')), false);
  } finally { cleanup(); }
});

test('read tools refuse anything outside the scope with a message the model can relay, and still serve project and Library files', async () => {
  const { root, project, cleanup } = fixture();
  const scope = createReadScope(() => project, () => [join(root, 'library')]);
  const run = async (name: string, args: Record<string, unknown>) => {
    const value = await readTools(project, scope).find((tool) => tool.name === name)!.execute(name, args as never);
    return JSON.parse((value.content[0] as { text: string }).text);
  };
  try {
    assert.equal((await run('read', { path: 'a.txt' })).text, 'inside');
    assert.equal((await run('read', { path: join(root, 'library/doc.txt') })).text, 'library document');
    assert.equal((await run('read', { path: 'link-inside' })).text, 'inside too');
    for (const path of ['../secret.txt', join(root, 'secret.txt'), '~/.ssh/id_rsa', 'link-file', 'link-dir/c.txt']) {
      await assert.rejects(run('read', { path }), /outside the learner's project folder[\s\S]*copy the file into the project folder/, path);
      await assert.rejects(run('grep', { path, pattern: 'x' }), /outside the learner's project folder/, path);
    }
    for (const path of ['..', '../outside', 'link-dir', '/etc', '~']) {
      await assert.rejects(run('ls', { path }), /outside the learner's project folder/, path);
      await assert.rejects(run('find', { path }), /outside the learner's project folder/, path);
    }
    // Searching the project never follows the links it contains: the secret they point at is not found.
    assert.equal((await run('grep', { path: '.', pattern: 'SYNTHETIC-SECRET' })).items.length, 0);
    assert.equal((await run('grep', { path: '.', pattern: 'inside' })).items.length, 2);
    const listing = (await run('ls', { path: '.' })).items.map((item: { path: string; kind: string }) => `${basename(item.path)}:${item.kind}`);
    assert.ok(listing.includes('link-file:symlink') && listing.includes('link-dir:symlink'), 'links are listed as links');
    assert.equal((await run('find', { path: '.', pattern: 'c.txt' })).items.length, 0);
  } finally { cleanup(); }
});

test('allowlisted commands that name a path outside the scope are not read-only', () => {
  const { root, project, cleanup } = fixture();
  const scope = createReadScope(() => project, () => [join(root, 'library')]);
  const ok = (command: string) => isReadOnlyCommand(command, (path) => scope.allows(path));
  try {
    for (const command of ['pwd', 'ls', 'ls -la', 'ls -R sub', 'cat a.txt', 'cat ./sub/b.txt', 'cat sub/../a.txt', 'cat missing.txt', `cat ${join(project, 'a.txt')}`, `cat ${join(root, 'library/doc.txt')}`, 'cat link-inside',
      'head -n 5 a.txt', 'wc -l a.txt sub/b.txt', 'grep -rn inside .', 'grep -rn /etc/passwd sub', "grep -r 'a/../b' .", 'rg -n inside', 'rg --files sub', 'find . -name "*.txt"', 'find sub -path "/etc/*"',
      'git status', 'git log -n 3', 'git log --oneline -- sub', 'git diff HEAD~1', 'git show HEAD:sub/b.txt', 'node --version'])
      assert.equal(ok(command), true, command);
    for (const command of ['cat /etc/hosts', 'cat /etc/passwd a.txt', 'cat a.txt /etc/hosts', 'cat ~/.ssh/id_rsa', 'cat "~/.ssh/id_rsa"', 'cat ../secret.txt', 'cat ..', 'ls ..', 'ls -la ../outside', 'ls /', 'ls /tmp',
      'cat link-file', 'cat link-dir/c.txt', 'ls link-dir', 'cat link-dir/../secret.txt', 'cat sub/../../secret.txt', `cat ${join(root, 'secret.txt')}`, `cat ${join(root, 'project-evil/x.txt')}`,
      'head -c 100 /etc/hosts', 'tail -n 3 ../secret.txt', 'wc -c /etc/hosts', 'grep -rn password /etc', 'grep -r x ../outside', 'grep -rn password . ..', 'rg password /etc', 'rg --files /etc', 'rg --files ..', 'rg x link-dir',
      'find / -name id_rsa', 'find .. -type f', 'find link-dir -type f', 'find . .. -name x',
      'git diff /etc/hosts /etc/passwd', 'git log -- ../secret.txt', 'git show /etc/passwd', 'cat /ETC/HOSTS', `cat ${swapCase(join(root, 'secret.txt'))}`,
      // Following links while walking a folder is not offered either.
      'grep -R inside .'])
      assert.equal(ok(command), false, command);
    // Without a path check the policy behaves as before (the callers that run commands always pass one).
    assert.equal(isReadOnlyCommand('cat /etc/hosts'), true);
  } finally { cleanup(); }
});

test('options that follow links while walking a folder are never read-only, whatever the program', () => {
  // A link inside the project that leads out (a cloned repository, `npm install file:../x`) must not turn a search into a read of the disk.
  const allowAll = (command: string) => isReadOnlyCommand(command);
  for (const command of ['rg -L x .', 'rg -L x', 'rg -uL x .', 'rg -iL x .', 'rg --follow x .', 'rg --follow=true x', 'grep -R x .', 'grep -rR x .', 'grep -R x', 'grep --dereference-recursive x .',
    'grep -S x .', 'find -L . -name x', 'find . -L -name x', 'find . -follow', 'find -H .', 'ls -L', 'ls -LR', 'ls -H', 'ls -RL .', 'ls --dereference', 'ls --dereference-command-line'])
    assert.equal(allowAll(command), false, command);
  // The same programs without those options stay available.
  for (const command of ['rg -i x .', 'rg -u x .', 'grep -r x .', 'ls -R', 'find . -name x']) assert.equal(allowAll(command), true, command);
});

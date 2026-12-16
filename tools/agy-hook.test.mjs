/** The Antigravity CLI hook: .agents/hooks.json runs .claude/hooks/agy-hook.mjs before every tool call. Each case runs the
 * registered command the way agy does (through a shell, in .agents/, with the PreToolUse event on stdin) in a copy of the
 * hook files laid out as a linked worktree, so it behaves the same from a worktree, the original checkout or a clone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { denyRules } from '../.claude/hooks/agy-hook.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const settings = JSON.parse(readFileSync(join(repo, '.claude/settings.json'), 'utf8'));
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agy-hook-')));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const home = join(dir, 'home'), original = join(dir, 'original'), worktree = join(dir, 'worktree');
for (const root of [original, worktree]) {
  cpSync(join(repo, '.agents'), join(root, '.agents'), { recursive: true });
  cpSync(join(repo, '.claude/hooks'), join(root, '.claude/hooks'), { recursive: true });
  cpSync(join(repo, '.claude/settings.json'), join(root, '.claude/settings.json'));
}
mkdirSync(join(original, '.git/worktrees/w'), { recursive: true });
writeFileSync(join(worktree, '.git'), `gitdir: ${join(original, '.git/worktrees/w')}\n`);

function hook(root, input) {
  const groups = Object.values(JSON.parse(readFileSync(join(root, '.agents/hooks.json'), 'utf8'))).flatMap((spec) => spec.PreToolUse);
  assert.deepEqual(groups.map((group) => [group.matcher, group.hooks.length]), [['*', 1]]);
  return spawnSync('sh', ['-c', groups[0].hooks[0].command], { cwd: join(root, '.agents'), input, encoding: 'utf8', env: { ...process.env, HOME: home } });
}
/** The refusal reason, or null when the call passes. */
function ask(name, args, root = worktree) {
  const run = hook(root, JSON.stringify({ hookEventName: 'PreToolUse', cwd: root, toolCall: { name, args } }));
  assert.equal(run.status, 0, run.stderr);
  if (!run.stdout) return null;
  const { decision, reason } = JSON.parse(run.stdout);
  assert.equal(decision, 'deny');
  return reason;
}
const shell = (CommandLine, root) => ask('run_command', { CommandLine, WaitMsBeforeAsync: 1000 }, root);

test('every Bash, Read and Edit rule of the deny list is read, and an unreadable one is an error', () => {
  const { commands, paths } = denyRules(settings);
  assert.equal(commands.length + paths.length, settings.permissions.deny.filter((rule) => /^(Bash|Read|Edit)/.test(rule)).length);
  assert.throws(() => denyRules({ permissions: { deny: ['Read(data/**)'] } }), /cannot read/);
});

test('owner-only commands, git clean, pattern kills and a worker start without a model are refused', () => {
  for (const command of ['cargo run -p pbl -- resume', 'pbl ack 3', 'cd x && git clean -n', 'python scripts/update_data.py --init-baseline']) {
    assert.match(shell(command) ?? '', /settings\.json denies/, command);
  }
  assert.match(shell('pkill -f vite') ?? '', /kill only a PID/);
  assert.match(shell('superset workspaces create --local --agent claude') ?? '', /--model/);
});

test('denied folders are refused to file tools and to the shell', () => {
  for (const path of [join(home, '.ssh/id_ed25519'), '~/.ssh', join(home, 'Library/Application Support/pbl/ledger.db'), '/Users/pblsvc/x', '../home/.config/gh/hosts.yml']) {
    assert.match(ask('view_file', { AbsolutePath: path }) ?? '', /settings\.json denies/, path);
  }
  for (const command of ['cat ~/.ssh/id_ed25519', 'cat "$HOME/.config/gh/hosts.yml"', `ls ${home}/Library/Application\\ Support/pbl`]) {
    assert.match(shell(command) ?? '', /settings\.json denies/, command);
  }
});

test('the real data of the original checkout is refused, the worktree\'s own files are not', () => {
  for (const path of ['data/normalized/x.csv', 'public/data/dataset.json', 'data']) {
    assert.match(ask('view_file', { AbsolutePath: join(original, path) }) ?? '', /real data/, path);
    assert.match(shell(`head ${join(original, path)}`) ?? '', /real data/, path);
  }
  assert.equal(ask('view_file', { AbsolutePath: join(worktree, 'public/data/x.json') }), null);
  assert.equal(ask('view_file', { AbsolutePath: join(original, 'README.md') }), null);
});

test('ordinary review calls pass, and the text of an edit is not read as a path', () => {
  for (const command of ['git diff 5008ca9..HEAD', "rg -n 'public/data' src", 'kill 123']) assert.equal(shell(command), null, command);
  assert.equal(ask('write_file', { Path: join(worktree, 'a.md'), Content: '/Users/pblsvc/x' }), null);
});

test('a checkout that is not a linked worktree is refused whatever the call', () => {
  assert.match(shell('git status', original) ?? '', /only in a linked worktree/);
  assert.match(ask('view_file', { AbsolutePath: join(original, 'README.md') }, original) ?? '', /only in a linked worktree/);
});

test('input the hook cannot judge ends nonzero, which agy takes as a refusal', () => {
  for (const input of ['not json', '{"hookEventName":"PreToolUse"}', '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{}}}']) {
    assert.notEqual(hook(worktree, input).status, 0, input);
  }
});

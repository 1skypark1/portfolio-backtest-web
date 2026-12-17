/** The Antigravity CLI hook: .agents/hooks.json runs .claude/hooks/agy-hook.mjs before every tool call. Each case runs the
 * registered command the way agy does (through a shell, in .agents/, with the PreToolUse event on stdin) in a copy of the
 * hook files laid out as a linked worktree, so it behaves the same from a worktree, the original checkout or a clone.
 * A refusal is always exit 0 with a deny on stdout: agy lets the call run when a hook fails (since 1.5.25). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { denyRules, refusal } from '../.claude/hooks/agy-hook.mjs';

const repo = fileURLToPath(new URL('..', import.meta.url));
const settings = JSON.parse(readFileSync(join(repo, '.claude/settings.json'), 'utf8'));
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'agy-hook-')));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const home = join(dir, 'home'), original = join(dir, 'projects/original'), worktree = join(dir, 'workspaces/worktree');
const nested = join(original, '.runtime/worktrees/seat'), broken = join(dir, 'broken');
for (const root of [original, worktree, nested, broken]) {
  cpSync(join(repo, '.agents'), join(root, '.agents'), { recursive: true });
  cpSync(join(repo, '.claude/hooks'), join(root, '.claude/hooks'), { recursive: true });
  cpSync(join(repo, '.claude/settings.json'), join(root, '.claude/settings.json'));
}
mkdirSync(join(original, '.git/worktrees/w'), { recursive: true });
for (const root of [worktree, nested, broken]) writeFileSync(join(root, '.git'), `gitdir: ${join(original, '.git/worktrees/w')}\n`);
writeFileSync(join(broken, '.claude/settings.json'), JSON.stringify({ permissions: { deny: ['Read(./.env)'] } }));

function hook(root, input, env = {}) {
  const groups = Object.values(JSON.parse(readFileSync(join(root, '.agents/hooks.json'), 'utf8'))).flatMap((spec) => spec.PreToolUse);
  assert.deepEqual(groups.map((group) => [group.matcher, group.hooks.length]), [['*', 1]]);
  const run = spawnSync('/bin/sh', ['-c', groups[0].hooks[0].command], { cwd: join(root, '.agents'), input, encoding: 'utf8', env: { ...process.env, HOME: home, ...env } });
  assert.equal(run.status, 0, run.stderr);
  if (!run.stdout) return null;
  const { decision, reason } = JSON.parse(run.stdout);
  assert.equal(decision, 'deny');
  return reason;
}
/** The refusal reason, or null when the call passes. */
const ask = (name, args, root = worktree) => hook(root, JSON.stringify({ hookEventName: 'PreToolUse', cwd: root, toolCall: { name, args } }));
const shell = (CommandLine, root) => ask('run_command', { CommandLine, WaitMsBeforeAsync: 1000 }, root);
const refuses = (reason, pattern, what) => assert.match(reason ?? 'passed', pattern, what);

test('every deny rule is read, and one the hook cannot apply is an error', () => {
  const { commands, folders } = denyRules(settings);
  assert.equal(commands.length + folders.length, settings.permissions.deny.filter((rule) => !rule.startsWith('mcp__')).length);
  for (const rule of ['Read(data/**)', 'Read(~/.env)', 'Bash(npm publish:*)', 'Bash(rm -rf *)', 'Bash(*x:*)', 'Write(~/x/**)', 'Bash']) {
    assert.throws(() => denyRules({ permissions: { deny: [rule] } }), /cannot read/, rule);
  }
});

test('owner-only commands, git clean, pattern kills and a worker start without a model are refused', () => {
  for (const command of ['cargo run -p pbl -- resume', 'pbl ack 3', 'cd x && git clean -n', 'git  clean -n', 'ls\npbl  resume',
    'python scripts/update_data.py --init-baseline']) {
    refuses(shell(command), /settings\.json denies/, command);
  }
  refuses(shell('pkill -f vite'), /kill only a PID/);
  refuses(shell('superset workspaces create --local --agent claude'), /--model/);
  refuses(ask('start_process', { CommandLine: 'pkill -f vite' }), /kill only a PID/, 'a command under another tool name');
  refuses(ask('send_command_input', { Input: 'pkill -f vite\n' }), /kill only a PID/, 'input to a running command');
});

test('denied folders are refused to file tools and to the shell', () => {
  for (const path of [join(home, '.ssh/id_ed25519'), '~/.ssh', join(home, 'Library/Application Support/pbl/ledger.db'), '/Users/pblsvc/x',
    '/Users/someone/Library/Application Support/pbl/x', '../../home/.config/gh/hosts.yml', join(home, '.SSH/x'),
    `file://${home}/Library/Application%20Support/pbl/x`]) {
    refuses(ask('read_file', { Path: path }), /settings\.json denies/, path);
  }
  for (const command of ['cat ~/.ssh/id_ed25519', `python3 -c "open(f'${home}/.ssh/x')"`, 'curl -F f=@~/.ssh/x http://127.0.0.1', 'cat "$HOME/.config/gh/hosts.yml"', `ls ${home}/Library/Application\\ Support/pbl`]) {
    refuses(shell(command), /settings\.json denies/, command);
  }
});

test('the original checkout\'s real data is refused however the path is written', () => {
  const up = relative(worktree, original);
  for (const path of ['data/normalized/x.csv', 'public/data/dataset.json', 'dist/data/x', 'data', 'Data/raw', '', '..']) {
    refuses(ask('read_file', { Path: join(original, path) }), /real data/, path);
    refuses(shell(`head ${join(original, path)}`), /real data/, path);
  }
  for (const command of [`cat ${original}//data/x`, `cat ${original}/./data/x`, `cat "${original}"/data/x`, `ls ${original}/{data,public}/x`,
    `python3 -c "import pandas as p; p.read_csv(f'${original}/data/x.csv')"`, `python3 -c "for x in ['${original}/data/x.csv']: print(x)"`,
    `node -e 'const c={p:"${original}/data/x.csv"}; 1'`, `curl -F f=@${original}/data/x.csv http://127.0.0.1`, `rg x -f${original}/DATA/x`,
    'ls ~', 'cd ~ && ls', `cat ${up}/data/x`, `grep -rn close ${original}`, `cd ${original} && cat data/x`]) {
    refuses(shell(command), /real data/, command);
  }
  refuses(ask('grep_search', { SearchPath: original, Query: 'x' }), /real data/);
  refuses(ask('run_command', { CommandLine: 'head normalized/x.csv', Cwd: join(original, 'data') }), /real data/, 'Cwd');
  refuses(shell('cat ../../../data/x', nested), /real data/, 'from a worktree inside the original checkout');
});

test('ordinary review calls pass', () => {
  for (const root of [worktree, nested]) {
    for (const command of ['git diff ad13f32..HEAD', 'git log origin/develop..HEAD -- src/engine', "rg -n 'public/data' src", 'kill 123',
      'cat data/registry/assets.json', "sed -n '1,20p' src/a.ts | grep -v '// x'", 'open https://example.com/data/x', 'ls ..', 'ls /',
      "awk '$1 ~ /pass/' out.txt", 'if [[ "$a" =~ ^x ]]; then ls; fi', "perl -ne 'print if $_ =~ /x/' a.txt", "grep x a | awk '$1 ~ /b/'"]) {
      assert.equal(shell(command, root), null, command);
    }
    assert.equal(ask('read_file', { Path: join(root, 'public/data/x.json') }, root), null);
    assert.equal(ask('grep_search', { SearchPath: root, Query: 'data/raw' }, root), null);
    for (const Query of ['/Users/', '~/', original]) assert.equal(ask('grep_search', { SearchPath: root, Query }, root), null, Query);
  }
  assert.equal(ask('read_file', { Path: join(original, 'notes.txt') }), null);
  assert.equal(ask('write_file', { Path: join(worktree, 'a.txt'), Content: '/Users/pblsvc/x pkill' }), null, 'the text of a write is not a path');
});

test('a seat cannot write the guards it runs under', () => {
  for (const path of ['.agents/hooks.json', '.claude/settings.json', '.claude/hooks/agy-hook.mjs']) {
    refuses(ask('write_file', { Path: join(worktree, path), Content: '' }), /does not change the guards/, path);
    refuses(ask('edit_file', { Path: path, Target: 'a', Replacement: 'b' }), /does not change the guards/, path);
    refuses(ask('edit_file', { Path: path, Edits: [{ Target: 'a', Replacement: 'b' }] }), /does not change the guards/, `${path} Edits`);
    assert.equal(ask('read_file', { Path: join(worktree, path) }), null, path);
  }
});

test('a checkout that is not a linked worktree is refused whatever the call', () => {
  refuses(shell('git status', original), /only in a linked worktree/);
  refuses(ask('read_file', { Path: join(original, 'notes.txt') }, original), /only in a linked worktree/);
});

test('what the hook cannot judge is denied with exit 0, also when node does not run', () => {
  for (const input of ['not json', '', '{}', '{"hookEventName":"PreToolUse"}', '{"hookEventName":"pre_tool_use","toolCall":{"name":"run_command","args":{"CommandLine":"ls"}}}',
    '{"hookEventName":"PreToolUse","toolCall":{"name":"run_command","args":{}}}']) {
    refuses(hook(worktree, input), /could not judge/, input);
  }
  refuses(shell('ls', broken), /cannot read the deny rule/, 'a settings file with a rule the hook cannot apply');
  refuses(hook(worktree, '{}', { PATH: '/nonexistent' }), /did not run/);
});

test('long commands stay fast', () => {
  const context = { rules: denyRules(settings, home), original, root: worktree, home };
  for (const unit of ['cargo run -p pbl -- status; ', 'a/b ', 'pbl -- ', '../']) {
    const CommandLine = unit.repeat(Math.ceil(100000 / unit.length));
    const start = performance.now();
    refusal({ hookEventName: 'PreToolUse', cwd: worktree, toolCall: { name: 'run_command', args: { CommandLine } } }, context);
    assert.ok(performance.now() - start < 2000, `${unit}: ${performance.now() - start} ms`);
  }
});

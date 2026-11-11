/** The PreToolUse hook that refuses pkill and killall (spec #32 story 25, ticket #34). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decide, isPatternKiller, MESSAGE } from '../.claude/hooks/refuse-pattern-kill.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const hook = fileURLToPath(new URL('../.claude/hooks/refuse-pattern-kill.mjs', import.meta.url));
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const check = (command) => decide(bash(command));

test('the message says to kill a PID the session started', () => {
  assert.match(MESSAGE, /kill only a PID you started in your worktree/);
  assert.match(MESSAGE, /kill <pid>/);
});

test('isPatternKiller: pkill and killall by name or path, nothing else', () => {
  for (const name of ['pkill', 'killall', '/usr/bin/pkill', '/usr/bin/killall', './pkill']) assert.equal(isPatternKiller(name), true, name);
  for (const name of ['kill', 'pgrep', 'pkill2', 'mypkill', 'killall5', '/usr/bin/kill', 'skill']) assert.equal(isPatternKiller(name), false, name);
});

test('refuses pkill -f x, pkill x and killall x, with other options and by full path', () => {
  for (const command of ['pkill -f x', 'pkill x', 'killall x', 'pkill -9 -f "merge-gate"', 'pkill -x node', 'killall -9 node', 'killall -s TERM node',
    '/usr/bin/pkill -f x', '/usr/bin/killall x', 'pkill', 'pkill -P 123', 'pkill -f "gate-test|worker-watch"']) {
    assert.equal(check(command), MESSAGE, command);
  }
});

test('refuses inside compound commands, after prefixes, in loops, pipes, groups, find -exec and shell -c strings', () => {
  for (const command of ['cd apps/web && pkill -f vite && npm test', 'npm run x; pkill -f x', 'true || killall node', 'pgrep -f x | pkill -f y',
    'echo hi\npkill -f x', 'if x; then pkill -f x; fi', 'for p in a b; do pkill -f "$p"; done', '(pkill -f x)', '{ killall node; }',
    'x=$(pkill -f x)', 'LC_ALL=C pkill -f x', 'env FOO=1 pkill -f x', 'sudo -u me killall node', 'sudo pkill -f x', 'nohup pkill -f x &', 'time pkill -f x',
    'echo a\\\n && pkill -f x', 'echo x | xargs pkill -f', 'find . -name x -exec pkill -f {} +',
    "bash -c 'pkill -f x'", 'sh -c "killall node"', "bash -lc 'cd x && pkill -f y'", "/bin/zsh -c 'pkill x'", "/opt/homebrew/bin/bash -c 'pkill x'", "bash -c \"bash -c 'pkill x'\""]) {
    assert.equal(check(command), MESSAGE, command);
  }
});

test('allows kill <pid>, kill with a signal, pgrep and lsof, and other programs whose names contain the words', () => {
  for (const command of ['kill 123', 'kill -9 123', 'kill -TERM $!', 'kill %1', 'kill $(lsof -ti :5173)', 'kill -- -123', 'pgrep -f x', 'lsof -ti :5173', 'killall5-notes',
    'skill list', 'echo $pid', 'bash -c "kill 123"', 'sh script.sh', 'bash -c', "bash -c 'echo hi'", 'npm run pkill-helper', 'node tools/pkill.mjs']) {
    assert.equal(check(command), null, command);
  }
});

test('allows text that only mentions the words: quoted arguments, commit messages, heredocs, comments', () => {
  for (const command of ['echo "pkill -f x"', "grep -rn 'killall' docs", 'git commit -m "refuse pkill and killall"', "git commit -m 'never run pkill -f'",
    'gh issue comment 31 --body "the pkill -f problem"', 'rg "pkill" tools', "cat <<'EOF' > notes.md\npkill -f x\nEOF\nls", 'cat <<-EOT\n\tkillall node\n\tEOT',
    'echo hi # pkill -f x', 'git log --grep=killall', 'printf "%s\\n" "pkill x"', "python3 script.py --flag pkill", "ls pkill", 'echo pkill', 'man killall']) {
    assert.equal(check(command), null, command);
  }
  // A call after the heredoc is still seen.
  assert.equal(check('cat <<EOF\nnotes\nEOF\npkill -f x'), MESSAGE);
});

test('never refuses another tool or a command it cannot parse; garbage input is allowed', () => {
  assert.equal(decide({ tool_name: 'Edit', tool_input: { command: 'pkill -f x' } }), null);
  assert.equal(decide({ tool_name: 'mcp__ccd_session__start_session', tool_input: {} }), null);
  for (const input of [null, {}, { tool_name: 'Bash' }, { tool_name: 'Bash', tool_input: {} }, { tool_name: 'Bash', tool_input: { command: 42 } }, bash('')])
    assert.equal(decide(input), null);
  for (const command of ["pkill -f 'x", 'echo "oops; pkill -f x', "echo it's; killall x"]) assert.equal(check(command), null, `unparseable: ${command}`);
});

test('long commands stay fast', () => {
  for (const unit of ['x;', 'a b ', '(', "'q' ", 'pkill-', 'bash -c ']) {
    const command = unit.repeat(Math.ceil(150000 / unit.length));
    const start = performance.now();
    check(command);
    assert.ok(performance.now() - start < 500, `${unit}: ${performance.now() - start} ms`);
  }
});

test('the hook process prints a PreToolUse deny on every platform, nothing to allow, and fails open on bad input', () => {
  const run = (stdin) => spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8' });
  const refused = run(JSON.stringify(bash('pkill -f x')));
  assert.equal(refused.status, 0);
  const out = JSON.parse(refused.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse');
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /kill only a PID you started/);
  const allowed = run(JSON.stringify(bash('kill 123')));
  assert.equal(allowed.status, 0); assert.equal(allowed.stdout, '');
  const broken = run('{not json');
  assert.equal(broken.status, 0); assert.equal(broken.stdout, ''); assert.match(broken.stderr, /allowed/);
});

test('settings.json registers it for Bash, and the harness command runs it', () => {
  const settings = JSON.parse(readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'));
  const bashEntry = settings.hooks.PreToolUse.find((entry) => entry.matcher === 'Bash');
  const commands = bashEntry.hooks.map((h) => h.command);
  assert.ok(commands.some((c) => c.includes('require-model-effort.mjs')), 'the model/effort hook is in the same entry');
  const kill = bashEntry.hooks.find((h) => h.command.includes('refuse-pattern-kill.mjs'));
  assert.ok(kill, 'the kill hook is registered for Bash');
  const r = spawnSync(kill.command, { shell: true, input: JSON.stringify(bash('killall node')), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason, /pkill/);
});

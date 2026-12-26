/** The PreToolUse hook that refuses a commit or push that a failing check does not stop (friction log F69). */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decide, isCheck, isCommit, MESSAGE } from '../.claude/hooks/refuse-ungated-commit.mjs';
import { decide as patternKill } from '../.claude/hooks/refuse-pattern-kill.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const hook = fileURLToPath(new URL('../.claude/hooks/refuse-ungated-commit.mjs', import.meta.url));
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const check = (command) => decide(bash(command));

test('refuses a commit or push that runs whatever the check said', () => {
  for (const command of [
    'cargo test --workspace 2>&1 | tail -8 && git commit -m x && git push', // F69, 2026-12-24
    'node --test ops/upgrade.test.mjs 2>&1 | grep -E "not ok|^# pass" | head -20\ngit add -A ops docs && git commit -q -F - <<\'EOF\'\nmsg\nEOF', // 2026-12-26
    'npm test; git commit -m x', 'npm test\ngit commit -m x', 'npm test & git commit -m x', 'npm test || true; git commit -m x',
    'npm test && echo ok; git commit -m x', 'npm test > log 2>&1; tail log; git push', 'npm test && git commit -m x; git push',
    'npx vitest run; git -C dir commit -m x', 'cd x && npm run typecheck; git add -A && git commit -m x', '(npm test; ls) && git commit -m x',
    'set -e; npm test | tail && git commit -m x', 'set -e; npm test && ls; git commit -m x', 'set -e; set +e; npm test; git commit -m x',
    'set -o pipefail; npm test | tail; git commit -m x',
    'npm test>log 2>&1; git commit -m x', 'npm test&>log; git commit -m x', 'npm --prefix x test; git commit -m x',
    'cargo --manifest-path x/Cargo.toml test | tail; git commit -m x', 'set -e\nif npm test; then ls; fi\ngit commit -m x', 'set -e; ! npm test; git commit -m x',
    '(set -e; npm test); git commit -m x', '(set -e; npm test; ls) && git commit -m x', 'set -e; { npm test; ls; pwd; } && git commit -m x', '{ npm test & } && git commit -m x; npm test; git push', 'pnpm -w test; git commit -m x',
    'npm test || { tail log; }; git commit -m x', 'npm test || { git commit -m x; exit 1; }', 'npm test || (tail log; exit 1); git commit -m x', '{ npm test; ls; }; git commit -m x', 'out=$(npm test | tail) && git commit -m x', 'npm test || echo failed; git commit -m x', '(npm test || exit 1); git push', '(npm test || { tail log; exit 1; }); git push',
  ]) assert.equal(check(command), MESSAGE, command);
});

test('allows a commit that a failing check stops', () => {
  for (const command of [
    'npm test && git commit -m x', 'npm test > log 2>&1 && git add -A && git commit -m x && git push', 'npm test &> log && git commit -m x',
    'npm test >| log && git commit -m x', 'npm test &&\n  git commit -m x', 'npm test \\\n  && git commit -m x', '(npm test) && git commit -m x',
    'npm test && git log | head -1 && git commit -m x', 'set -o pipefail; npm test | tail && git commit -m x',
    'set -euo pipefail\nnpm test | tail\ngit commit -m x', 'set -e; npm test; git commit -m x', 'setopt pipefail; npm test | tail && git commit -m x',
    'npm test && git add $(git diff --name-only) && git commit -m x', 'npm test && git add `git diff --name-only` . && git commit -m x',
    'npm test && (git add -A; git commit -m x)', 'npm test && { git add -A && git commit -m x; }', 'npm test && { git add -A; git commit -m x; }',
    'npm test > log 2>&1 || { tail log; exit 1; }\ngit commit -m x', 'npm test &&\n  # commit it\n\n  git commit -m x', '{ npm test; } && git commit -m x',
    '(set -e; npm test) && git commit -m x', 'set -e; (npm test); git commit -m x', 'set -e; npm test; npm run check && git commit -m x', 'set -e\n{ npm test\n}\ngit commit -m x', 'npm test || exit 1\ngit commit -m x',
    '(npm test || exit 1) && git commit -m x', 'cd "$(git rev-parse --show-toplevel)" && npm test && git push', 'npm test>log 2>&1 && git push',
    'npm test && git commit -q -F - <<\'EOF\'\nRun npm test; then push\nEOF', 'npm test && git commit -m "$(cat <<\'EOF\'\nnpm test; git push\nEOF\n)"',
  ]) assert.equal(check(command), null, command);
});

test('allows a check after the commit, a commit without a check, and text that only mentions them', () => {
  for (const command of ['git commit -m x; npm test', 'git add -A; git commit -m "npm test; passes"', 'npm test; git status', 'npm test | tail; echo "git commit"',
    'npm run build; git commit -m x', 'npm ci; git push', 'grep -rn "npm test" docs; git commit -m x', 'npm test | tail # then git commit',
    'cat <<EOF > notes\nnpm test\nEOF\ngit commit -m x', 'npm test; git log --grep=commit']) {
    assert.equal(check(command), null, command);
  }
});

test('isCheck and isCommit', () => {
  for (const line of ['npm test', 'npm t', 'npm run test:e2e', 'npm run -s check', 'npm --silent run typecheck', 'npx vitest run', 'npx --yes playwright test e2e/x.spec.ts',
    'node_modules/.bin/tsc --noEmit', 'node --test tools/x.test.mjs', 'cargo +stable clippy', 'cargo fmt --all --check', '.venv/bin/python -m pytest -q', 'pytest', 'shellcheck ops/x.sh']) {
    const [name, ...args] = line.split(' ');
    assert.equal(isCheck(name, args), true, line);
  }
  for (const line of ['npm run build', 'npm install vitest', 'npx', 'npx playwright install', 'node tools/test.mjs', 'cargo build', 'cargo fmt', 'python -m venv pytest', 'python x.py', 'test -f x']) {
    const [name, ...args] = line.split(' ');
    assert.equal(isCheck(name, args), false, line);
  }
  for (const line of ['git commit', '/usr/bin/git push', 'git -C x -c a=b --no-pager commit -m y']) assert.equal(isCommit(...((w) => [w[0], w.slice(1)])(line.split(' '))), true, line);
  for (const line of ['git log commit', 'git stash push', 'gh push', 'git']) assert.equal(isCommit(...((w) => [w[0], w.slice(1)])(line.split(' '))), false, line);
});

test('the pkill hook still sees a call after a redirection', () => {
  for (const command of ['x 2>&1; pkill y', 'x &> log && pkill y', 'x 2>&1 | pkill y', 'x >| log; pkill y', 'echo a\\>& pkill y', 'x & pkill y',
    'echo node | xargs killall&>/dev/null', 'pkill&>/dev/null -f vite', 'pkill>log -f x', 'killall 2>/dev/null node',
    'sudo -n>/dev/null pkill -f vite', 'echo vite | xargs -r>/dev/null pkill -f', 'FOO=1>/dev/null pkill -f vite', "bash -x>log -c 'pkill -f vite'", '>log pkill x', 'cat < <(pkill x)']) assert.ok(patternKill(bash(command)), command);
});

test('never refuses another tool or a command it cannot parse, and long commands stay fast', () => {
  assert.equal(decide({ tool_name: 'Edit', tool_input: { command: 'npm test; git commit' } }), null);
  for (const input of [null, {}, { tool_name: 'Bash' }, bash(42), bash(''), bash("npm test; git commit -m 'x")]) assert.equal(decide(input), null);
  for (const unit of ['npm test;', 'npm test&&', 'npm test|', 'git commit;', '(', ')', '`', '>&', 'npx ', '$(npm test;', 'npm test)&&', 'constructor -x;']) {
    const command = `${unit.repeat(Math.ceil(150000 / unit.length))} git commit`;
    const start = performance.now();
    check(command);
    assert.ok(performance.now() - start < 500, `${unit}: ${performance.now() - start} ms`);
  }
});

test('settings.json registers it for Bash; it denies, allows with no output, and fails open on bad input', () => {
  const settings = JSON.parse(readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'));
  const registered = settings.hooks.PreToolUse.find((entry) => entry.matcher === 'Bash').hooks.find((h) => h.command.includes('refuse-ungated-commit.mjs'));
  assert.ok(registered, 'the hook is registered for Bash');
  const refused = spawnSync(registered.command, { shell: true, input: JSON.stringify(bash('npm test; git commit -m x')), encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: root } });
  assert.equal(refused.status, 0, refused.stderr);
  assert.equal(JSON.parse(refused.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const run = (stdin) => spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8' });
  assert.equal(run(JSON.stringify(bash('npm test && git commit -m x'))).stdout, '');
  const broken = run('{not json');
  assert.equal(broken.status, 0); assert.equal(broken.stdout, ''); assert.match(broken.stderr, /allowed/);
});

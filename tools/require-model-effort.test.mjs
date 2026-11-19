import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { decide } from '../.claude/hooks/require-model-effort.mjs';

const hook = fileURLToPath(new URL('../.claude/hooks/require-model-effort.mjs', import.meta.url));
const start = (tool_input) => ({ tool_name: 'mcp__ccd_session__start_session', tool_input });
const brief = { initiation: 'user_asked', title: 't', prompt: 'p', background: 'b'.repeat(80) };

test('a fresh session without model or effort is denied, naming what is missing', () => {
  assert.match(decide(start(brief)), /explicit model and effort/);
  assert.match(decide(start({ ...brief, model: 'claude-sonnet-5-5' })), /explicit effort/);
  assert.match(decide(start({ ...brief, effort: 'high' })), /explicit model/);
  assert.match(decide(start({ ...brief, model: ' ', effort: 'high' })), /explicit model/);
  assert.match(decide(start({ ...brief, initiation: 'own_initiative' })), /explicit model and effort/);
});

test('the denial points at this project\'s routing section and friction entry', () => {
  assert.match(decide(start(brief)), /모델과 effort 라우팅.*F1/);
});

test('an explicit model and effort, or a call that cannot take them, is allowed', () => {
  assert.equal(decide(start({ ...brief, model: 'claude-sonnet-5-5', effort: 'high' })), null);
  assert.equal(decide(start({ proposal_id: 'task_1' })), null);
  assert.equal(decide(start({ initiation: 'offer', title: 't' })), null);
  assert.equal(decide(start({ ...brief, context: 'fork' })), null);
  assert.equal(decide(start({ ...brief, target: 'cloud' })), null);
  assert.equal(decide({ tool_name: 'Bash', tool_input: {} }), null);
});

test('the hook process prints a PreToolUse deny, prints nothing to allow, and fails open on bad input', () => {
  const run = (stdin) => spawnSync(process.execPath, [hook], { input: stdin, encoding: 'utf8' });
  const denied = run(JSON.stringify(start(brief)));
  assert.equal(denied.status, 0);
  const out = JSON.parse(denied.stdout).hookSpecificOutput;
  assert.equal(out.hookEventName, 'PreToolUse'); assert.equal(out.permissionDecision, 'deny');
  const allowed = run(JSON.stringify(start({ ...brief, model: 'claude-sonnet-5-5', effort: 'high' })));
  assert.equal(allowed.status, 0); assert.equal(allowed.stdout, '');
  const broken = run('{not json');
  assert.equal(broken.status, 0); assert.equal(broken.stdout, ''); assert.match(broken.stderr, /allowed/);
});

const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
const create = 'superset workspaces create --local --project p --branch claude/x --agent claude --prompt "do it"';

test('a Paradev worker start without --model or --effort is denied', () => {
  assert.match(decide(bash(create)), /needs --model and --effort/);
  assert.match(decide(bash(`${create} --model sonnet`)), /needs --effort/);
  assert.match(decide(bash(`${create} --effort medium`)), /needs --model/);
  assert.match(decide(bash(`${create} --model --effort medium`)), /needs --model/);
  assert.match(decide(bash('paradev agents create --workspace w --local --agent codex --prompt p')), /needs --model and --effort/);
  assert.match(decide(bash(`cd /x && ${create} --json | jq .`)), /needs --model and --effort/);
});

test('a Paradev start with both flags, or one that cannot take them, is allowed', () => {
  assert.equal(decide(bash(`${create} --model sonnet --effort medium`)), null);
  assert.equal(decide(bash(`${create} --model=gpt-6.2-sol --effort=high`)), null);
  assert.equal(decide(bash('superset workspaces create --local --project p --branch claude/x')), null);
  assert.equal(decide(bash('superset agents create --workspace w --local --agent superset --prompt p')), null);
  assert.equal(decide(bash('superset agents create --workspace w --local --agent claude --resume-session s')), null);
  assert.equal(decide(bash('superset agents create --workspace w --local --agent claude --fork-session s')), null);
  assert.equal(decide(bash('superset agents list --local --json')), null);
  assert.equal(decide(bash('superset terminals send --workspace w --terminal t --text "--agent claude"')), null);
  assert.equal(decide(bash('git status')), null);
});

test('a start is checked at any command position, a quoted mention is not', () => {
  assert.match(decide(bash(`git fetch; ${create}`)), /needs --model/);
  assert.match(decide(bash(`ID=$(${create} --quiet)`)), /needs --model/);
  assert.match(decide(bash(`FOO=1 ~/.paradev/bin/${create}`)), /needs --model/);
  assert.match(decide(bash(`true\n${create}`)), /needs --model/);
  assert.equal(decide(bash(`echo "run ${create}"`)), null);
  assert.equal(decide(bash('python3 - <<EOF\ns = "holding `superset workspaces create --agent x`"\nEOF')), null);
});

test('loops, conditionals, groups and command prefixes are checked; each start needs its own flags', () => {
  const S = 'superset workspaces create --agent claude';
  for (const command of [`for t in 1; do ${S}; done`, `if true; then ${S}; fi`, `if x; then :; else ${S}; fi`,
    `{ ${S}; }`, `! ${S}`, `env ${S}`, `nohup ${S} &`, `time ${S}`, `echo a | xargs ${S}`, `sudo ${S}`,
    'superset workspaces \\\ncreate --agent claude',
    `${S} --model sonnet --effort medium && ${S}`,
    `${S} --prompt "use --model sonnet --effort medium"`]) {
    assert.match(decide(bash(command)) ?? '', /needs --model/, command);
  }
  assert.equal(decide(bash(`${S} --model "sonnet" --effort 'medium' && ${S} --model opus --effort high`)), null);
  assert.equal(decide(bash(`git commit -m "${S}"`)), null);
  assert.equal(decide(bash(`gh issue comment 1 --body '${S}'`)), null);
});

test('long commands without a start stay fast', () => {
  for (const unit of ['x;', 'a=;', 'superset;', '/;(']) {
    const command = unit.repeat(Math.ceil(150000 / unit.length));
    const start = performance.now();
    decide(bash(command));
    assert.ok(performance.now() - start < 200, `${unit}: ${performance.now() - start} ms`);
  }
});

test('escaped quotes and comments do not hide a later start', () => {
  const S = 'superset workspaces create --agent claude';
  for (const command of [`# don't\n${S}`, `echo "a \\" b"; ${S}`, `echo it\\'s; ${S}`]) {
    assert.match(decide(bash(command)) ?? '', /needs --model/, command);
  }
  assert.equal(decide(bash(`echo hi # ${S}`)), null);
});

test('long Paradev-path commands with start-like characters stay fast', () => {
  for (const unit of ['!', '{', 'x{', 'do=', '!superset', ' do', 'then!']) {
    const command = `cd /Users/x/.paradev/w && superset workspaces list; cat <<E\n${unit.repeat(Math.ceil(150000 / unit.length))}`;
    const start = performance.now();
    decide(bash(command));
    assert.ok(performance.now() - start < 200, `${unit}: ${performance.now() - start} ms`);
  }
});

test('a Codex start is judged like a Claude one and the denial carries this project\'s routing and the Codex line', () => {
  const codex = 'superset agents create --workspace w --local --agent codex --prompt p';
  const reason = decide(bash(codex));
  assert.match(reason, /needs --model and --effort/);
  assert.match(reason, /모델과 effort 라우팅.*F1/);
  assert.match(reason, /Codex: Sol low \(ordinary\), Sol medium \(hard tickets\), Sol high \(review, audit\)/);
  assert.match(reason, /Sonnet medium/);
  assert.equal(decide(bash(`${codex} --model gpt-6.2-sol --effort medium`)), null);
  assert.match(decide(bash(`${codex} --effort medium`)), /needs --model/);
});

test('the hook process denies a Bash worker start and allows a complete one', () => {
  const run = (command) => spawnSync(process.execPath, [hook], { input: JSON.stringify(bash(command)), encoding: 'utf8' });
  const denied = run(create);
  assert.equal(denied.status, 0);
  assert.equal(JSON.parse(denied.stdout).hookSpecificOutput.permissionDecision, 'deny');
  const allowed = run(`${create} --model haiku --effort low`);
  assert.equal(allowed.status, 0); assert.equal(allowed.stdout, '');
});

test('settings.json registers both hooks for Bash and the start_session entry is unchanged', () => {
  const settings = JSON.parse(readFileSync(new URL('../.claude/settings.json', import.meta.url), 'utf8'));
  const entries = settings.hooks.PreToolUse;
  const startEntry = entries.find((entry) => entry.matcher === 'mcp__ccd_session__start_session');
  assert.ok(startEntry?.hooks.some((h) => h.command.includes('require-model-effort.mjs')));
  const bashEntry = entries.find((entry) => entry.matcher === 'Bash');
  const commands = bashEntry.hooks.map((h) => h.command);
  assert.ok(commands.some((c) => c.includes('require-model-effort.mjs')), 'the model/effort hook is registered for Bash');
  assert.ok(commands.some((c) => c.includes('refuse-pattern-kill.mjs')), 'the pkill hook is registered for Bash');
});

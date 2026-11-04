import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

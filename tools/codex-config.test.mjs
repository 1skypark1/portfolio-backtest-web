import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
const key = (text, name) => text.match(new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];

test('project config pins Sol low, no web search and a core-only shell environment', () => {
  const cfg = read('.codex/config.toml');
  assert.equal(key(cfg, 'model'), 'gpt-6.2-sol');
  assert.equal(key(cfg, 'model_reasoning_effort'), 'low');
  assert.equal(key(cfg, 'web_search'), 'disabled');
  assert.match(cfg, /\[shell_environment_policy\][^[]*inherit\s*=\s*"core"/);
});

test('exactly the four roles exist, with the routed models and efforts', () => {
  const files = readdirSync(root + '.codex/agents').sort();
  assert.deepEqual(files, ['data-auditor.toml', 'implementer.toml', 'reviewer.toml', 'scout.toml']);
  const want = { implementer: ['gpt-6.2-sol', 'low'], reviewer: ['gpt-6.2-sol', 'high'], 'data-auditor': ['gpt-6.2-sol', 'high'], scout: ['gpt-6-luna', 'medium'] };
  for (const [name, [model, effort]] of Object.entries(want)) {
    const t = read(`.codex/agents/${name}.toml`);
    assert.equal(key(t, 'name'), name);
    assert.equal(key(t, 'model'), model);
    assert.equal(key(t, 'model_reasoning_effort'), effort);
  }
});

test('every role points at this repository\'s documents and bans the owner-only commands', () => {
  for (const f of readdirSync(root + '.codex/agents')) {
    const t = read(`.codex/agents/${f}`);
    assert.match(t, /AGENTS\.md/, f);
    assert.match(t, /docs\/harness\/process\.md/, f);
    assert.match(t, /owner-only commands listed in AGENTS\.md|pbl resume/, f);
  }
  const impl = read('.codex/agents/implementer.toml');
  for (const banned of ['--accept-restatement', '--init-baseline', 'pbl resume', 'pbl arm', 'live orders', 'keys', 'pkill', 'stop and report']) {
    assert.ok(impl.includes(banned), `implementer lacks ${banned}`);
  }
  assert.match(impl, /data-auditor/, 'implementer names the data-auditor step');
  assert.doesNotMatch(impl, /unless the brief hands/, 'a Codex worker never runs a data update');
  assert.match(read('.codex/agents/data-auditor.toml'), /Read only/);
  assert.match(read('.codex/agents/data-auditor.toml'), /order arming or passkey-approval bypass/);
  for (const doc of impl.match(/docs\/[\w./-]+\.md/g)) assert.ok(existsSync(root + doc), `${doc} is missing`);
});

// The other project's name is put together here so that this file does not spell it out.
const otherProject = new RegExp(['other', 'project'].join(''), 'i');

test('no other-project specifics remain in the Codex files', () => {
  const all = ['.codex/config.toml', ...readdirSync(root + '.codex/agents').map((f) => `.codex/agents/${f}`)].map(read).join('\n');
  for (const stale of [/runbooks\//, /merge-gate/, /apps\/web/, /\bD1\b/, /\bdevelop\b/, /\bweb\/ /, /codex-run/, /security_reviewer/, /\[windows\]/, otherProject]) {
    assert.doesNotMatch(all, stale);
  }
});

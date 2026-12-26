import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
const key = (text, name) => text.match(new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm'))?.[1];

test('project config keeps the approval, sandbox and shell environment settings, and pins no model', () => {
  const cfg = read('.codex/config.toml');
  assert.equal(key(cfg, 'approval_policy'), 'on-request');
  assert.equal(key(cfg, 'sandbox_mode'), 'workspace-write');
  assert.match(cfg, /\[shell_environment_policy\][^[]*inherit\s*=\s*"core"/);
  assert.doesNotMatch(cfg, /^(model|model_reasoning_effort|web_search)\b/m);
});

test('exactly the four roles exist, and none pins a model or an effort (ADR 0006)', () => {
  const files = readdirSync(root + '.codex/agents').sort();
  assert.deepEqual(files, ['data-auditor.toml', 'implementer.toml', 'reviewer.toml', 'scout.toml']);
  for (const file of files) {
    const t = read(`.codex/agents/${file}`);
    assert.equal(key(t, 'name'), file.replace('.toml', ''));
    assert.doesNotMatch(t, /^(model|model_reasoning_effort)\b/m, file);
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
  assert.match(impl, /--incremental or --full only in the original checkout/);
  assert.match(read('.codex/agents/data-auditor.toml'), /Read only/);
  assert.match(read('.codex/agents/data-auditor.toml'), /order arming or passkey-approval bypass/);
  for (const doc of impl.match(/docs\/[\w./-]+\.md/g)) assert.ok(existsSync(root + doc), `${doc} is missing`);
});

test('no other-project specifics remain in the Codex files', () => {
  const all = ['.codex/config.toml', ...readdirSync(root + '.codex/agents').map((f) => `.codex/agents/${f}`)].map(read).join('\n');
  for (const stale of [/runbooks\//, /merge-gate/, /apps\/web/, /\bD1\b/, /\bdevelop\b/, /\bweb\/ /, /codex-run/, /security_reviewer/, /\[windows\]/]) {
    assert.doesNotMatch(all, stale);
  }
});

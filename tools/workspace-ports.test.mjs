import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WORKSPACE_ENV, devPort, e2ePort, inWorkspace } from './workspace-ports.mjs';

function withFile(text, run) {
  const dir = mkdtempSync(join(tmpdir(), 'workspace-ports-'));
  const file = join(dir, 'paradev.env');
  if (text !== null) writeFileSync(file, text);
  try { return run(file); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('the workspace file is the checkout\'s own .runtime/paradev.env', () => {
  assert.match(WORKSPACE_ENV, /\/\.runtime\/paradev\.env$/);
  assert.doesNotMatch(WORKSPACE_ENV, /\/tools\/\.runtime\//);
});

test('with the workspace file, dev and E2E use the ports it names', () => {
  withFile('# ports 6110-6119\nPBL_DEV_PORT=6110\nPBL_E2E_PORT=6111\n', (file) => {
    assert.equal(devPort({ env: {}, file }), 6110);
    assert.equal(e2ePort({ env: {}, file }), 6111);
  });
});

test('without the file the original checkout keeps 5173 and 4173', () => {
  withFile(null, (file) => {
    assert.equal(devPort({ env: {}, file }), 5173);
    assert.equal(e2ePort({ env: {}, file }), 4173);
  });
});

test('a file without a port line leaves that port at its default', () => {
  withFile('# nothing here\nPORT=1\nPBL_DEV_PORT=6120\n', (file) => {
    assert.equal(devPort({ env: {}, file }), 6120);
    assert.equal(e2ePort({ env: {}, file }), 4173);
  });
});

test('the environment wins over the workspace file', () => {
  withFile('PBL_DEV_PORT=6110\nPBL_E2E_PORT=6111\n', (file) => {
    assert.equal(e2ePort({ env: { PBL_E2E_PORT: '4999' }, file }), 4999);
    assert.equal(devPort({ env: { PBL_DEV_PORT: '5999' }, file }), 5999);
    assert.equal(devPort({ env: { PBL_E2E_PORT: '4999' }, file }), 6110, 'each variable overrides only its own port');
  });
  withFile(null, (file) => assert.equal(e2ePort({ env: { PBL_E2E_PORT: '4180' }, file }), 4180));
});

test('an environment value that is not a port is an error, never a silent default', () => {
  withFile(null, (file) => {
    assert.throws(() => e2ePort({ env: { PBL_E2E_PORT: 'abc' }, file }), /PBL_E2E_PORT="abc" is not a port/);
    assert.throws(() => devPort({ env: { PBL_DEV_PORT: '70000' }, file }), /PBL_DEV_PORT="70000" is not a port/);
  });
});

test('a port in the workspace file that is not a port is an error naming the file', () => {
  withFile('PBL_DEV_PORT=99999\nPBL_E2E_PORT=56x1\n', (file) => {
    assert.throws(() => devPort({ env: {}, file }), /PBL_DEV_PORT="99999" in .*paradev\.env is not a port/);
    assert.throws(() => e2ePort({ env: {}, file }), /PBL_E2E_PORT="56x1" in .*paradev\.env is not a port/);
    assert.equal(e2ePort({ env: { PBL_E2E_PORT: '4180' }, file }), 4180, 'the environment still wins');
  });
});

test('only a checkout with the workspace file counts as a workspace', () => {
  withFile('PBL_DEV_PORT=6110\n', (file) => assert.equal(inWorkspace({ file }), true));
  withFile(null, (file) => assert.equal(inWorkspace({ file }), false));
});

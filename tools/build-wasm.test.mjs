import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WASM_BINDGEN_VERSION, parseBindgenVersion } from './build-wasm.mjs'

test('reads the version out of `wasm-bindgen --version`', () => {
  assert.equal(parseBindgenVersion('wasm-bindgen 0.2.130\n'), '0.2.130')
  assert.equal(parseBindgenVersion('wasm-bindgen 0.2.100 (abcdef)'), '0.2.100')
  assert.equal(parseBindgenVersion(''), null)
  assert.equal(parseBindgenVersion('command not found'), null)
})

test('the pinned CLI version is the version the crate pins', async () => {
  const { readFileSync } = await import('node:fs')
  const manifest = readFileSync(new URL('../crates/pbl-wasm/Cargo.toml', import.meta.url), 'utf8')
  assert.ok(manifest.includes(`wasm-bindgen = "=${WASM_BINDGEN_VERSION}"`))
})

test('reads target_directory out of `cargo metadata` output', async () => {
  const { parseTargetDirectory } = await import('./build-wasm.mjs')
  assert.equal(parseTargetDirectory(JSON.stringify({ packages: [], target_directory: '/shared/target', workspace_root: '/w' })), '/shared/target')
  assert.equal(parseTargetDirectory('{"packages":[]}'), null)
  assert.equal(parseTargetDirectory('{"target_directory":""}'), null)
  assert.equal(parseTargetDirectory('not json'), null)
  assert.equal(parseTargetDirectory(''), null)
})

test('the target directory is cargo\'s answer, or CARGO_TARGET_DIR, never an assumed <root>/target', async () => {
  const { resolveTargetDirectory } = await import('./build-wasm.mjs')
  assert.equal(resolveTargetDirectory({}, () => '/elsewhere/target'), '/elsewhere/target')
  assert.equal(resolveTargetDirectory({ CARGO_TARGET_DIR: '/tmp/ct' }, () => assert.fail('metadata must not be needed')), '/tmp/ct')
  // A relative CARGO_TARGET_DIR is relative to the project root, where cargo runs.
  const relative = resolveTargetDirectory({ CARGO_TARGET_DIR: 'out/t' }, () => assert.fail('metadata must not be needed'))
  assert.ok(relative.endsWith('/out/t') && relative.startsWith('/'))
  assert.equal(resolveTargetDirectory({}, () => null), null)
})

test('the stamp counts only when both generated files are still there', async () => {
  const { isUpToDate } = await import('./build-wasm.mjs')
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'build-wasm-test-'))
  try {
    assert.equal(isUpToDate('h', 'h', dir), false)
    writeFileSync(join(dir, 'pbl_wasm.js'), '')
    assert.equal(isUpToDate('h', 'h', dir), false, 'the .wasm is missing')
    writeFileSync(join(dir, 'pbl_wasm_bg.wasm'), '')
    assert.equal(isUpToDate('h', 'h', dir), true)
    assert.equal(isUpToDate('old', 'h', dir), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

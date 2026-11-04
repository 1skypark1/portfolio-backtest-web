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

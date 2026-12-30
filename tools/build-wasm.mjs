// Builds crates/pbl-wasm for the browser: `cargo build --release --target wasm32-unknown-unknown`, then the
// wasm-bindgen CLI (`--target web`) into src/wasm/pkg (gitignored). Every npm script that needs the engine
// (typecheck, test, build, dev, e2e) runs this first. It is a no-op when the compiled .wasm has not changed.
//
// Needs on the machine: the rustup target wasm32-unknown-unknown (listed in rust-toolchain.toml, so `rustup toolchain
// install` adds it) and the wasm-bindgen CLI at exactly the version the crate pins (Cargo.toml: wasm-bindgen = "=...").
// wasm-opt (binaryen) is used when it is on PATH and is not required.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const WASM_BINDGEN_VERSION = '0.2.130'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'src', 'wasm', 'pkg')
const stampFile = join(outDir, '.build-stamp')

// `cargo` is usually installed by rustup under ~/.cargo/bin, which a non-login shell may not have on PATH.
const env = { ...process.env, PATH: [join(homedir(), '.cargo', 'bin'), process.env.PATH ?? ''].join(delimiter) }

function run(command, args, { quiet = false } = {}) {
  const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit', maxBuffer: 64 * 1024 * 1024 })
  if (result.error) return { ok: false, notFound: result.error.code === 'ENOENT', stdout: '', status: null }
  return { ok: result.status === 0, notFound: false, stdout: result.stdout ?? '', status: result.status }
}

function fail(message) {
  console.error(`build:wasm: ${message}`)
  process.exit(1)
}

/** `wasm-bindgen 0.2.130` -> `0.2.130`, or null when the CLI is missing. */
export function parseBindgenVersion(output) {
  return /wasm-bindgen\s+(\d+\.\d+\.\d+)/.exec(output)?.[1] ?? null
}

/** The `target_directory` of `cargo metadata --format-version 1 --no-deps` output, or null when it cannot be read. */
export function parseTargetDirectory(output) {
  try {
    const dir = JSON.parse(output)?.target_directory
    return typeof dir === 'string' && dir !== '' ? dir : null
  } catch {
    return null
  }
}

/**
 * Where cargo puts build output. Never assumed to be `<root>/target`: CARGO_TARGET_DIR, a `build.target-dir` in a cargo
 * config or a shared target directory move it, and reading an old .wasm from the wrong place would build a stale glue.
 * CARGO_TARGET_DIR wins, as it does for cargo (a relative one is relative to the directory cargo runs in, the root).
 */
export function resolveTargetDirectory(envVars, metadata) {
  const fromEnv = envVars.CARGO_TARGET_DIR
  if (fromEnv) return resolve(root, fromEnv)
  return metadata()
}

/**
 * Whether the generated glue is current: the stamp matches and both generated files exist (the stamp is written after
 * them, so a missing or deleted .wasm means the stamp cannot be trusted).
 */
export function isUpToDate(stamp, hash, outputDir) {
  return stamp === hash && existsSync(join(outputDir, 'pbl_wasm.js')) && existsSync(join(outputDir, 'pbl_wasm_bg.wasm'))
}

function main() {
  const cli = run('wasm-bindgen', ['--version'], { quiet: true })
  const installed = cli.ok ? parseBindgenVersion(cli.stdout) : null
  if (installed !== WASM_BINDGEN_VERSION) {
    fail(
      `wasm-bindgen CLI ${WASM_BINDGEN_VERSION} is required (found ${installed ?? 'none'}). ` +
        `Install it with: cargo install wasm-bindgen-cli --version ${WASM_BINDGEN_VERSION} --locked`,
    )
  }

  const cargo = run('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown', '-p', 'pbl-wasm'])
  if (cargo.notFound) fail('cargo was not found. Install Rust with rustup (https://rustup.rs).')
  if (!cargo.ok) fail('cargo build failed. If the target is missing: rustup target add wasm32-unknown-unknown')
  const targetDir = resolveTargetDirectory(env, () => {
    const metadata = run('cargo', ['metadata', '--format-version', '1', '--no-deps', '--locked'], { quiet: true })
    return metadata.ok ? parseTargetDirectory(metadata.stdout) : null
  })
  if (!targetDir) fail('could not find cargo\'s target directory (`cargo metadata` failed; set CARGO_TARGET_DIR to override)')
  const inputWasm = join(targetDir, 'wasm32-unknown-unknown', 'release', 'pbl_wasm.wasm')
  if (!existsSync(inputWasm)) fail(`expected ${inputWasm} after the build`)

  const optimizer = run('wasm-opt', ['--version'], { quiet: true }).ok
  const hash = createHash('sha256').update(readFileSync(inputWasm)).update(`bindgen ${installed} opt ${optimizer}`).digest('hex')
  if (existsSync(stampFile) && isUpToDate(readFileSync(stampFile, 'utf8'), hash, outDir)) return

  mkdirSync(outDir, { recursive: true })
  const bindgen = run('wasm-bindgen', ['--target', 'web', '--out-dir', outDir, '--out-name', 'pbl_wasm', inputWasm])
  if (!bindgen.ok) fail('wasm-bindgen failed')
  let optimized = false
  if (optimizer) {
    const file = join(outDir, 'pbl_wasm_bg.wasm')
    if (run('wasm-opt', ['-O3', '--enable-bulk-memory', '--enable-nontrapping-float-to-int', '-o', file, file]).ok) {
      optimized = true
    } else {
      console.warn('build:wasm: wasm-opt failed; using the unoptimised .wasm')
    }
  }
  if (optimizer && !optimized) return
  writeFileSync(stampFile, hash)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()

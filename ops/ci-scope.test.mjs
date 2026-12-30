// Tests for ops/ci-scope.sh and the `ci_checks` path map of ops/paths.sh (#85): which checks a CI run runs. Everything
// runs in temp git repos shaped like a pull request run (HEAD is the merge commit of a base and a head).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scopeScript = fileURLToPath(new URL('ci-scope.sh', import.meta.url))
const pathsSource = readFileSync(new URL('paths.sh', import.meta.url), 'utf8')

export const CHECKS = ['typecheck', 'vitest', 'build', 'e2e', 'rust', 'pytest', 'tools', 'deny']
/** The names of the map that no CI job runs: ops/land.sh and ops/release-check.sh run them on this Mac. */
const MAC_ONLY = ['e2e', 'rust']
const CI = CHECKS.filter((c) => !MAC_ONLY.includes(c))

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' }

/** A repo whose HEAD merges a branch that changes `files` into `develop`, as GitHub's pull request checkout does.
 * `base` is the content of ops/paths.sh on the base branch (null: none). */
function pullRequest(files, { base = pathsSource, prepare } = {}) {
  const repo = mkdtempSync(join(tmpdir(), 'ci-scope-'))
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: repo, encoding: 'utf8', env })
    assert.equal(r.status, 0, r.stderr)
    return r.stdout.trim()
  }
  const write = (file, content) => {
    mkdirSync(dirname(join(repo, file)), { recursive: true })
    writeFileSync(join(repo, file), content)
  }
  git('init', '-q', '-b', 'develop')
  write('seed.txt', 'seed\n')
  if (base !== null) write('ops/paths.sh', base)
  if (prepare) prepare(write)
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  git('checkout', '-q', '-b', 'change')
  for (const [file, content] of Object.entries(Array.isArray(files) ? Object.fromEntries(files.map((f) => [f, `${f}\n`])) : files)) {
    if (content === null) git('rm', '-q', file)
    else write(file, content)
  }
  git('add', '-A')
  git('commit', '-q', '--allow-empty', '-m', 'head')
  git('checkout', '-q', 'develop')
  git('merge', '-q', '--no-ff', '-m', 'merge', 'change')
  return { repo, git }
}

/** Runs ci-scope.sh in `repo` and returns the outputs as an object, plus the names of the CI checks that run. */
function scope(repo, event = 'pull_request') {
  const r = spawnSync('bash', [scopeScript, event], { cwd: repo, encoding: 'utf8', env })
  const lines = r.stdout.split('\n').filter(Boolean)
  for (const l of lines) assert.match(l, /^[a-z0-9]+=(true|false)$/, `only key=value lines go to $GITHUB_OUTPUT: ${l}`)
  const out = Object.fromEntries(lines.map((l) => l.split('=')))
  return { status: r.status, err: r.stderr, out, run: CI.filter((c) => out[c] === 'true').sort() }
}
const checksFor = (files, options) => {
  const r = scope(pullRequest(files, options).repo)
  assert.equal(r.status, 0, r.err)
  return r.run
}
const only = (...names) => names.sort()
const ALL = only(...CI)

test('every output is written, `linux` sums up the checks, and the checks of this Mac are no output', () => {
  const r = scope(pullRequest(['docs/log.md']).repo)
  assert.deepEqual(Object.keys(r.out).sort(), [...CI, 'linux'].sort())
  assert.equal(r.out.linux, 'false')
  for (const file of ['docs/CONTRACT.md', 'crates/pbl-ledger/src/lib.rs', 'e2e/a.spec.ts']) {
    const { out } = scope(pullRequest([file]).repo)
    assert.equal(out.linux, 'true', file)
  }
})

test('a pull request that changes only documents runs none of the path-scoped checks', () => {
  assert.deepEqual(checksFor(['docs/log.md', 'docs/state.md', 'NOTES.md', 'docs/harness/flow.md', '.claude/agents/x.md', 'docs/design/mock.mjs']), [])
})

test('a document that a test reads runs that test and no more', () => {
  for (const f of ['docs/CONTRACT.md', 'docs/m6/toss-shape-extract.py']) assert.deepEqual(checksFor([f]), only('pytest', 'tools'), f)
  for (const f of ['docs/harness/ci.md', 'README.md']) assert.deepEqual(checksFor([f]), only('tools'), f)
})

test('data and engine paths run every check', () => {
  for (const f of ['data/registry/assets.json', 'pipeline/a.py', 'scripts/update_data.py', 'vectors/golden/a.json', 'tests/test_a.py', 'tools/a.mjs', 'public/sw.js', 'src/engine-client/a.ts',
    'crates/pbl-engine/src/lib.rs', 'crates/pbl-core/src/lib.rs', 'crates/pbl-wasm/src/lib.rs']) {
    assert.deepEqual(checksFor([f]), ALL, f)
  }
})

test('dependencies, tool versions and CI settings run every check', () => {
  for (const f of ['package.json', 'package-lock.json', 'requirements.txt', 'Cargo.toml', 'Cargo.lock', 'crates/pbl-gateway/Cargo.toml', 'crates/pbl/Cargo.toml', 'rust-toolchain.toml',
    'deny.toml', '.gitleaks.toml', '.gitleaksignore', 'ops/tool-versions.sh', 'ops/ops.test.mjs', 'ops/paths.sh', 'ops/ci-scope.sh', '.github/workflows/ci.yml', '.github/workflows/new.yml']) {
    const files = f === 'ops/paths.sh' ? { [f]: `${pathsSource}\n# edited\n` } : [f]
    assert.deepEqual(checksFor(files), ALL, f)
  }
})

test('a path no rule knows runs every check', () => {
  for (const f of ['vite.config.ts', 'index.html', 'tsconfig.json', 'playwright.config.ts', 'somewhere/new.thing', 'crates/pbl-new/src/lib.rs', 'src/engine/types.ts', '.gitignore', 'LICENSE']) {
    assert.deepEqual(checksFor([f]), ALL, f)
  }
})

test('a code path runs the checks that read it, and the tool tests, which scan all code', () => {
  assert.deepEqual(checksFor(['src/App.tsx']), only('typecheck', 'vitest', 'build', 'tools'))
  assert.deepEqual(checksFor(['e2e/a.spec.ts']), only('typecheck', 'tools'))
  for (const crate of ['pbl', 'pbl-account', 'pbl-gateway', 'pbl-ledger', 'pbl-notify', 'pbl-toss', 'pbl-toss-fake']) {
    assert.deepEqual(checksFor([`crates/${crate}/src/lib.rs`]), only('tools'), crate)
  }
  // The web client and its browser tests read the gateway's example answers.
  assert.deepEqual(checksFor(['crates/pbl-gateway/api/examples/status.json']), only('typecheck', 'vitest', 'tools'))
  for (const f of ['ops/install.sh', 'ops/a.test.mjs', '.githooks/pre-push', '.claude/settings.json', '.claude/hooks/x.mjs', '.codex/config.toml', '.agents/hooks.json', '.paradev/config.toml', 'orca.yaml']) {
    assert.deepEqual(checksFor([f]), only('tools'), f)
  }
})

test('the checks of several paths add up', () => {
  assert.deepEqual(checksFor(['docs/log.md', 'docs/CONTRACT.md', 'crates/pbl-ledger/src/lib.rs']), only('pytest', 'tools'))
  assert.deepEqual(checksFor(['docs/log.md', 'e2e/a.spec.ts', 'vite.config.ts']), ALL)
})

test('a moved or deleted file counts through its old name', () => {
  const moved = pullRequest({ 'crates/pbl-engine/src/a.rs': null, 'docs/a.md': 'x\n' }, { prepare: (write) => write('crates/pbl-engine/src/a.rs', 'x\n') })
  assert.deepEqual(scope(moved.repo).run, ALL)
})

test('a path with spaces or non-ASCII letters is classified by what it is', () => {
  assert.deepEqual(checksFor(['docs/한글 기록.md']), [])
  assert.deepEqual(checksFor(['src/한글 이름.ts']), only('typecheck', 'vitest', 'build', 'tools'))
})

test('develop pushes and manual runs run every check, whatever changed', () => {
  const { repo } = pullRequest(['docs/log.md'])
  for (const event of ['push', 'workflow_dispatch', 'merge_group', 'something_else']) assert.deepEqual(scope(repo, event).run, ALL, event)
})

test('the base branch decides what a path needs, so a pull request cannot narrow its own checks in ops/paths.sh', () => {
  const nothing = `${pathsSource}\nci_checks() { :; }\n`
  assert.deepEqual(checksFor({ 'ops/paths.sh': nothing, 'src/App.tsx': 'x\n' }), ALL)
})

test('every doubt runs every check: no map on the base, no merge commit, or an empty change', () => {
  assert.deepEqual(checksFor(['docs/log.md'], { base: null }), ALL, 'the base has no ops/paths.sh')
  assert.deepEqual(checksFor(['docs/log.md'], { base: '# no ci_checks here\n' }), ALL, 'the base map is older than the scoping')
  assert.deepEqual(checksFor([]), ALL, 'no changed path')
  const { repo, git } = pullRequest(['docs/log.md'])
  git('checkout', '-q', 'change')
  assert.deepEqual(scope(repo).run, ALL, 'HEAD is not a merge commit')
})

test('the map still names the checks of this Mac, for ops/land.sh, and a name nobody knows runs every check', () => {
  const need = (file) => spawnSync('bash', ['-c', `${pathsSource}\nci_checks "$1"`, 'bash', file], { encoding: 'utf8' }).stdout.trim().split(' ').sort()
  assert.deepEqual(need('crates/pbl-ledger/src/lib.rs'), only('rust', 'tools'))
  assert.deepEqual(need('src/App.tsx'), only('typecheck', 'vitest', 'build', 'e2e', 'tools'))
  assert.deepEqual(need('e2e/a.spec.ts'), only('typecheck', 'e2e', 'tools'))
  assert.deepEqual(need('crates/pbl-gateway/api/examples/status.json'), only('typecheck', 'vitest', 'e2e', 'rust', 'tools'))
  for (const file of ['crates/pbl-engine/src/lib.rs', 'vite.config.ts', 'Cargo.lock']) assert.deepEqual(need(file), only(...CHECKS), file)
  assert.deepEqual(checksFor(['docs/log.md'], { base: 'ci_checks() { echo rusty; }\n' }), ALL)
  assert.deepEqual(checksFor(['docs/log.md'], { base: 'ci_checks() { echo rust; }\n' }), [])
})

test('a git failure fails the step instead of choosing nothing', () => {
  const r = spawnSync('bash', [scopeScript, 'pull_request'], { cwd: mkdtempSync(join(tmpdir(), 'no-repo-')), encoding: 'utf8', env })
  assert.notEqual(r.status, 0)
  assert.equal(r.stdout, '')
  assert.equal(spawnSync('bash', [scopeScript], { encoding: 'utf8', env }).status, 2, 'an event name is required')
})

test('shellcheck is clean', () => {
  const sc = spawnSync('shellcheck', ['-x', scopeScript, fileURLToPath(new URL('paths.sh', import.meta.url))], { encoding: 'utf8', cwd: fileURLToPath(new URL('..', import.meta.url)) })
  assert.equal(sc.status, 0, sc.stdout + sc.stderr)
})

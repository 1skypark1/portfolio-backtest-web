// Guard for the docs-only push class in ops/paths.sh (friction log F31, #37). merge-lock.sh runs only gitleaks on a
// push that changes docs-only paths, so a gate test that reads such a file lets that push break the next
// `npm run check`. This scans the test code the gates run for string literals that name a tracked repo file and fails
// when ops/paths.sh calls one of them docs-only. It is static: a path built at run time (from a variable or from
// file contents) and a directory listing are not seen. There is no exception list: a fixture a test writes into a temp
// directory uses a name that is not a tracked file (ops/merge-lock.test.mjs uses docs/log.md, not docs/history.md).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const pathsScript = fileURLToPath(new URL('paths.sh', import.meta.url))

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
const trackedSet = new Set(tracked)

/**
 * Test code the gates run, as a superset of their globs: `npm run test:tools` (tools/*.test.mjs, ops/*.test.mjs),
 * vitest (vite.config.ts include), pytest (test_*.py anywhere, conftest.py, helpers under tests/), the e2e that
 * merge-lock.sh runs (e2e/*.spec.ts), and shared test support code.
 */
export function isGateTestFile(file) {
  return (
    /\.(test|spec)\.(mjs|cjs|js|ts|tsx)$/.test(file) ||
    /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/.test(file) ||
    /^tests\/.*\.(py|ts|tsx|mjs)$/.test(file) ||
    /(^|\/)test-support\/.*\.(ts|tsx|mjs|js)$/.test(file)
  )
}

/**
 * Candidate repo paths a file names: each string literal, and each run of literals joined by `,`, `/` or `+` (so
 * `join(root, 'docs', 'x.md')` and `ROOT / "docs" / "x.md"` read as `docs/x.md`). Every candidate is resolved from
 * the repo root and from the file's own directory (`new URL('../x', import.meta.url)`).
 */
export function namedPaths(file, src) {
  const quotes = file.endsWith('.py')
    ? /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g
    : /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g
  const lits = [...src.matchAll(quotes)].map((m) => ({ s: m[1] ?? m[2] ?? m[3], start: m.index, end: m.index + m[0].length }))
  const out = []
  for (let i = 0; i < lits.length; i++) {
    let joined = lits[i].s
    const add = (literal) => {
      if (literal.startsWith('/')) return
      for (const p of [posix.normalize(literal), posix.join(posix.dirname(file), literal)]) out.push({ literal, path: p })
    }
    add(joined)
    for (let j = i + 1; j < lits.length && /^\s*[,/+]\s*$/.test(src.slice(lits[j - 1].end, lits[j].start)); j++) {
      joined += '/' + lits[j].s
      add(joined)
    }
  }
  return out
}

/** The subset of `paths` that ops/paths.sh calls docs-only, asked of the shell function itself. */
function docsOnly(paths) {
  if (paths.length === 0) return new Set()
  // A missing function must fail here, not read as "nothing is docs-only".
  const script = 'source "$0" && declare -F docs_only_path >/dev/null || exit 2; for p in "$@"; do if docs_only_path "$p"; then printf "%s\\n" "$p"; fi; done'
  const r = spawnSync('bash', ['-c', script, pathsScript, ...paths], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return new Set(r.stdout.split('\n').filter(Boolean))
}

/** Every (test file, literal, repo path) where gate test code names a tracked docs-only file. */
function docsOnlyReads() {
  const hits = []
  for (const file of tracked.filter(isGateTestFile)) {
    for (const n of namedPaths(file, readFileSync(root + file, 'utf8'))) {
      if (trackedSet.has(n.path)) hits.push({ file, ...n })
    }
  }
  const docs = docsOnly([...new Set(hits.map((h) => h.path))])
  return hits.filter((h) => docs.has(h.path))
}

test('the scan covers each gate: tools, ops, vitest, pytest and e2e test files', () => {
  const files = tracked.filter(isGateTestFile)
  for (const dir of ['tools/', 'ops/', 'src/', 'tests/', 'e2e/']) {
    assert.ok(files.some((f) => f.startsWith(dir) && /\.(test|spec)\.\w+$|\/test_[^/]*\.py$/.test(f)), `no test file under ${dir}`)
  }
})

test('the literal scan finds repo paths the way tests write them', () => {
  const paths = (file, src) => namedPaths(file, src).map((n) => n.path)
  assert.ok(paths('tools/a.test.mjs', "new URL('../.claude/settings.json', import.meta.url)").includes('.claude/settings.json'))
  assert.ok(paths('tools/a.test.mjs', "join(repo, '.paradev', 'config.toml')").includes('.paradev/config.toml'))
  assert.ok(paths('tests/test_a.py', 'PROJECT_ROOT / "docs" / "CONTRACT.md"').includes('docs/CONTRACT.md'))
  assert.ok(paths('tools/a.test.mjs', "read('docs/a.md')").includes('docs/a.md'))
  assert.ok(!paths('tests/test_a.py', '# see `docs/a.md`').includes('docs/a.md'), 'backticks are not Python strings')
})

test('no gate test reads a file that a docs-only push may change', () => {
  assert.deepEqual(
    docsOnlyReads().map((h) => `${h.file}: '${h.literal}' -> ${h.path}`),
    [],
    'these files are docs-only in ops/paths.sh, so a push changing only them skips the gate that reads them. ' +
      'Make the path code in docs_only_path (and its comment and docs/harness/process.md), or, for a fixture the ' +
      'test writes into a temp directory, use a name that is not a tracked file.',
  )
})

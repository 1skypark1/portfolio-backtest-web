// Guard for the path classes of ops/paths.sh (friction log F31, #37, #85). A landing runs only the checks
// `ci_checks` gives its changed paths, so code that reads a file whose change would not run it lets that change land
// and break develop. This scans every tracked code file that is not itself docs-only (tests, their helpers, e2e
// support, scripts and crates the tests call) for string literals that name a tracked repo file, and fails when the map
// does not give that file the check that runs the reader. It is static: a path built from a variable in the middle, read
// from file contents, listed from a directory, or written unquoted in a shell script is not seen (the full run of
// develop after every landing catches those, except for the Rust tests and e2e, which wait for ops/release-check.sh).
// There is no exception list: a fixture a test writes into a temp directory uses a name that is not a tracked file
// (ops/ci-scope.test.mjs uses docs/log.md, not docs/history.md).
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
const CODE = /\.(mjs|cjs|js|ts|tsx|py|sh|rs)$/

/** The subset of `paths` that ops/paths.sh calls docs-only, asked of the shell function itself. */
function docsOnly(paths) {
  if (paths.length === 0) return new Set()
  // A missing function must fail here, not read as "nothing is docs-only".
  const script = 'source "$0" && declare -F docs_only_path >/dev/null || exit 2; for p in "$@"; do if docs_only_path "$p"; then printf "%s\\n" "$p"; fi; done'
  const r = spawnSync('bash', ['-c', script, pathsScript, ...paths], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return new Set(r.stdout.split('\n').filter(Boolean))
}

/** `ci_checks` of each path, asked of the shell function itself. */
function ciChecks(paths) {
  const script = 'source "$0" && declare -F ci_checks >/dev/null || exit 2; for p in "$@"; do c="$(ci_checks "$p")"; printf "%s\\t%s\\n" "$p" "$c"; done'
  const r = spawnSync('bash', ['-c', script, pathsScript, ...paths], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return new Map(r.stdout.split('\n').filter(Boolean).map((l) => {
    const [path, checks] = l.split('\t')
    return [path, checks.split(' ').filter(Boolean)]
  }))
}

/** The checks that run a code file, so a change of what it reads must select them. */
function runners(file) {
  if (/^src\/.*\.test\.tsx?$/.test(file)) return ['vitest']
  // Helpers of the vitest and e2e tests; the public build does not include them.
  if (file.startsWith('src/test-support/')) return ['vitest', 'e2e']
  if (file.startsWith('src/')) return ['vitest', 'build', 'e2e']
  if (file.startsWith('e2e/') || file === 'playwright.config.ts') return ['e2e']
  if (file === 'vite.config.ts') return ['vitest', 'build', 'e2e']
  if (/^(tests|pipeline|scripts)\//.test(file)) return ['pytest']
  if (file.startsWith('crates/')) return ['rust']
  if (/^(tools|ops|\.claude|\.githooks)\//.test(file)) return ['tools']
  return []
}

/** Code the checks may run: every tracked code file outside the docs-only paths. */
function scannedFiles() {
  const code = tracked.filter((f) => CODE.test(f))
  const docs = docsOnly(code)
  return code.filter((f) => !docs.has(f))
}

/** String literals in `src`, in order. Python, shell and Rust have no backtick strings (Rust's 'a' is a char). */
function literals(file, src) {
  const quotes = /\.(py|sh|rs)$/.test(file)
    ? /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g
    : /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g
  return [...src.matchAll(quotes)].map((m) => ({ text: m[1] ?? m[2] ?? m[3], start: m.index, end: m.index + m[0].length }))
}

/**
 * The fixed part of a literal as a relative path: a leading root interpolation (`${root}`, `{ROOT}`, `$root`), leading
 * slashes (`root + '/docs/x.md'`) and an import query (`?raw`) are dropped.
 */
function fixedPart(text) {
  return text.replace(/^(\$\{[^}]*\}|\{[^}]*\}|\$\w+)/, '').replace(/^\/+/, '').replace(/\?.*$/, '')
}

/**
 * Candidate repo paths a file names: each literal, and each run of literals joined by `,`, `/` or `+` (so
 * `join(root, 'docs', 'x.md')` and `ROOT / "docs" / "x.md"` read as `docs/x.md`). Every candidate is resolved from
 * the repo root, from the file's own directory (`new URL('../x', import.meta.url)`) and, in a crate, from the crate
 * root (`Path::new(env!("CARGO_MANIFEST_DIR")).join("../../x")`).
 */
export function namedPaths(file, src) {
  const lits = literals(file, src)
  const out = []
  const crate = file.match(/^crates\/[^/]+/)?.[0]
  const bases = ['.', posix.dirname(file), ...(crate ? [crate] : [])]
  const addCandidate = (literal) => {
    for (const base of bases) out.push({ literal, path: posix.join(base, literal) })
  }
  for (let i = 0; i < lits.length; i++) {
    let joined = fixedPart(lits[i].text)
    addCandidate(joined)
    for (let j = i + 1; j < lits.length && /^\s*[,/+]\s*$/.test(src.slice(lits[j - 1].end, lits[j].start)); j++) {
      joined += '/' + fixedPart(lits[j].text)
      addCandidate(joined)
    }
  }
  return out
}

/** Every (code file, literal, repo path) where scanned code names a tracked file. */
function reads() {
  const hits = []
  for (const file of scannedFiles()) {
    for (const n of namedPaths(file, readFileSync(root + file, 'utf8'))) {
      if (trackedSet.has(n.path)) hits.push({ file, ...n })
    }
  }
  return hits
}

test('the scan reaches the code of every check: tools, ops, vitest, pytest, e2e and cargo', () => {
  const files = scannedFiles()
  for (const dir of ['tools/', 'ops/', 'src/', 'tests/', 'e2e/', 'scripts/', 'crates/']) {
    assert.ok(files.some((f) => f.startsWith(dir)), `nothing scanned under ${dir}`)
  }
  assert.ok(files.some((f) => f.startsWith('e2e/') && !/\.spec\./.test(f)), 'e2e support files are scanned too')
})

test('the literal scan finds repo paths the way code writes them', () => {
  const paths = (file, src) => namedPaths(file, src).map((n) => n.path)
  const cases = [
    ['tools/a.test.mjs', "new URL('../.claude/settings.json', import.meta.url)", '.claude/settings.json'],
    ['tools/a.test.mjs', "join(repo, '.paradev', 'config.toml')", '.paradev/config.toml'],
    ['tools/a.test.mjs', "path.join(__dirname, '..', 'docs', 'a.md')", 'docs/a.md'],
    ['tools/a.test.mjs', 'readFileSync(`${root}/docs/a.md`)', 'docs/a.md'],
    ['tools/a.test.mjs', "readFileSync(root + '/docs/a.md')", 'docs/a.md'],
    ['src/a/b.test.ts', "import md from '../../docs/a.md?raw'", 'docs/a.md'],
    ['tests/test_a.py', 'PROJECT_ROOT / "docs" / "CONTRACT.md"', 'docs/CONTRACT.md'],
    ['tests/test_a.py', 'open(f"{ROOT}/docs/a.md")', 'docs/a.md'],
    ['ops/a.sh', 'cat "$root/docs/a.md"', 'docs/a.md'],
    ['crates/x/tests/a.rs', 'Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/a.md")', 'docs/a.md'],
    ['crates/x/tests/a.rs', 'concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/a.md")', 'docs/a.md'],
  ]
  for (const [file, src, want] of cases) assert.ok(paths(file, src).includes(want), `${src} -> ${want}`)
  assert.ok(!paths('tests/test_a.py', '# see `docs/a.md`').includes('docs/a.md'), 'backticks are not Python strings')
})

test('every file a check reads selects that check when it changes', () => {
  const hits = reads()
  const checks = ciChecks([...new Set(hits.map((h) => h.path))])
  const missing = hits.flatMap((h) =>
    runners(h.file)
      .filter((r) => !checks.get(h.path).includes(r))
      .map((r) => `${h.file}: '${h.literal}' -> ${h.path} does not run ${r}`),
  )
  assert.deepEqual(
    [...new Set(missing)],
    [],
    'a pull request that changes only these files would skip the check that reads them. Give the path that check in ' +
      'ci_checks (ops/paths.sh), or, for a fixture the test writes into a temp directory, use a name that is not a ' +
      'tracked file.',
  )
})

// The tests of src/ that need the real data are skipped in CI: before a merge they run only in check:data, and
// data-gate asks for that run only when a changed file is in data_path (ops/paths.sh). So everything such a test covers
// has to be in data_path: the test itself and every file it imports, however indirectly.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const tracked = new Set(execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean))
const source = (file) => readFileSync(posix.join(root, file), 'utf8')

/** The tracked file an import names; undefined for what the build writes (src/wasm/pkg). */
function resolve(from, spec) {
  const base = posix.join(posix.dirname(from), spec.replace(/\?.*$/, ''))
  if (base.startsWith('src/wasm/pkg/')) return undefined
  const found = [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`].find((file) => tracked.has(file))
  assert.ok(found, `${from} imports ${spec}, which no tracked file answers`)
  return found
}

test('every file a real-data test of src/ covers is a data path', () => {
  const tests = [...tracked].filter((file) => /^src\/.*\.test\.tsx?$/.test(file) && /hasRealData|loadRealDataset|PBL_REAL_DATA_DIR/.test(source(file)))
  assert.ok(tests.includes('src/lib/reliability.test.ts') && tests.includes('src/state/runComparison.test.ts'), tests.join(', '))
  const covered = new Set(tests)
  for (const file of covered) {
    if (!/\.tsx?$/.test(file)) continue
    for (const [, spec] of source(file).matchAll(/(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](\.\.?\/[^'"]+)['"]/g)) {
      const next = resolve(file, spec)
      if (next) covered.add(next) // a Set keeps iterating over what is added while it is walked
    }
  }
  const out = spawnSync('bash', ['-c', 'source ops/paths.sh; for f in "$@"; do data_path "$f" || printf "%s\\n" "$f"; done', 'x', ...covered], { cwd: root, encoding: 'utf8' })
  assert.equal(out.status, 0, out.stderr)
  assert.deepEqual(out.stdout.split('\n').filter(Boolean).sort(), [], 'add these to data_path in ops/paths.sh')
})

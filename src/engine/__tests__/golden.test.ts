// Golden-vector runner. Reads every vectors/golden/*.json, runs the engine and compares with `expected`.
// The vectors are language independent (the Rust engine reads the same files), so nothing here may be needed to
// understand them: the format is described in vectors/golden/README.md. Add a case by adding a file.

import { afterAll, describe, expect, it } from 'vitest'

import { runBacktest, type BacktestOptions, type Dataset, type Portfolio } from '../index'

interface Vector {
  id: string
  description: string
  tags?: string[]
  derivation: string[]
  dataset: Dataset
  portfolio: Portfolio
  options: BacktestOptions
  expected: Record<string, unknown>
  /** Per-path tolerance. Keys: `default`, an exact path like `rebalances[0].cost`, or a path with indices removed. */
  tolerance?: Record<string, number>
  /**
   * Known disagreement between the hand calculation and the engine, documented in the README table: the exact set of
   * `expected` paths that do not match (e.g. `["metrics.cagr"]`). The case passes only while the engine mismatches on
   * precisely these paths: a mismatch outside the list, or a listed path that now matches, fails the case.
   */
  expectedFailure?: string[]
}

/** One place where the engine result does not match `expected`. `path` uses the `tolerance` syntax (`rebalances[0].cost`). */
interface Mismatch {
  path: string
  message: string
}

const DEFAULT_TOLERANCE = 1e-9

const raw = import.meta.glob('../../../vectors/golden/*.json', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>
const vectors: { file: string; vector: Vector }[] = Object.entries(raw)
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([file, text]) => ({ file: file.slice(file.lastIndexOf('/') + 1), vector: JSON.parse(text) as Vector }))

function toleranceFor(tolerance: Record<string, number> | undefined, path: string): number {
  if (!tolerance) return DEFAULT_TOLERANCE
  const stripped = path.replace(/\[\d+\]/g, '')
  return tolerance[path] ?? tolerance[stripped] ?? tolerance['default'] ?? DEFAULT_TOLERANCE
}

/** `expected` is matched as a subset: every key it names must match, extra keys in `actual` are ignored. */
function compare(actual: unknown, expected: unknown, path: string, tolerance: Record<string, number> | undefined, out: Mismatch[]): void {
  const fail = (message: string): void => {
    out.push({ path, message: `${path}: ${message}` })
  }
  if (expected === null) {
    if (actual !== null) fail(`expected null, got ${JSON.stringify(actual)}`)
    return
  }
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      fail(`expected ${expected}, got ${String(actual)}`)
      return
    }
    // |a - e| <= tol * max(1, |e|): relative for values of 1 or more, absolute below.
    const tol = toleranceFor(tolerance, path)
    if (Math.abs(actual - expected) > tol * Math.max(1, Math.abs(expected))) fail(`expected ${expected}, got ${actual} (tol ${tol})`)
    return
  }
  if (typeof expected === 'string' || typeof expected === 'boolean') {
    if (actual !== expected) fail(`expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    return
  }
  if (Array.isArray(expected)) {
    const list = Array.isArray(actual) ? actual : ArrayBuffer.isView(actual) ? Array.from(actual as unknown as ArrayLike<number>) : null
    if (!list) {
      fail(`expected an array, got ${typeof actual}`)
      return
    }
    if (list.length !== expected.length) {
      fail(`expected length ${expected.length}, got ${list.length}`)
      return
    }
    expected.forEach((item, i) => compare(list[i], item, `${path}[${i}]`, tolerance, out))
    return
  }
  if (typeof expected === 'object') {
    if (typeof actual !== 'object' || actual === null) {
      fail(`expected an object, got ${String(actual)}`)
      return
    }
    for (const [key, value] of Object.entries(expected)) {
      const here = path ? `${path}.${key}` : key
      if (!(key in actual)) out.push({ path: here, message: `${here}: missing in the result` })
      else compare((actual as Record<string, unknown>)[key], value, here, tolerance, out)
    }
    return
  }
  fail('unsupported expected value')
}

/** Every mismatch between the engine result and `expected`, with no cap (the expectedFailure rule compares the full set). */
function mismatches(vector: Vector): Mismatch[] {
  const outcome = runBacktest(vector.dataset, vector.portfolio, vector.options)
  const out: Mismatch[] = []
  compare(outcome, vector.expected, '', vector.tolerance, out)
  if (out.length > 0 && outcome.status === 'failure') out.push({ path: '', message: `(engine failed with ${outcome.reason}: ${outcome.message})` })
  return out
}

const OPTION_KEYS: ReadonlySet<string> = new Set([
  'start', 'end', 'dataMode', 'initialUsd', 'monthlyContributionUsd', 'rebalance', 'reinvestDistributions',
  'feeBps', 'slippageBps', 'taxRatePct', 'fxMode', 'real',
])

/** Null when `expectedFailure` is a non-empty list of distinct, non-empty mismatch paths such as ["metrics.cagr"]. */
function expectedFailureError(list: unknown): string | null {
  if (!Array.isArray(list) || list.length === 0) return 'must be a non-empty list of mismatch paths such as ["metrics.cagr"], not a boolean or an empty list'
  if (!list.every((path) => typeof path === 'string' && path.length > 0)) return 'every entry must be a non-empty string'
  if (new Set(list).size !== list.length) return 'paths must be distinct'
  return null
}

/**
 * Verdict for one vector. Without `expectedFailure` every mismatch is a failure. With it, the set of mismatching paths
 * must equal the listed set exactly: `unlisted` are mismatches the list does not document (a regression hidden behind a
 * known disagreement), `vanished` are listed paths that now match (the disagreement is gone, remove it from the list).
 * The case passes only if both are empty.
 */
function judge(vector: Vector, found: Mismatch[]): { ok: boolean; problems: string[]; documented: string[] } {
  const listed = vector.expectedFailure
  if (listed === undefined) return { ok: found.length === 0, problems: found.map((m) => m.message), documented: [] }
  const actualPaths = new Set(found.filter((m) => m.path !== '').map((m) => m.path))
  const listedPaths = new Set(listed)
  const problems: string[] = []
  for (const m of found) if (m.path !== '' && !listedPaths.has(m.path)) problems.push(`not in expectedFailure: ${m.message}`)
  for (const path of listedPaths) if (!actualPaths.has(path)) problems.push(`${path}: listed in expectedFailure but now matches the hand calculation: remove it from the list`)
  return { ok: problems.length === 0, problems, documented: found.filter((m) => m.path === '' || listedPaths.has(m.path)).map((m) => m.message) }
}

const known: { id: string; lines: string[] }[] = []

describe('golden vectors', () => {
  it('finds the vector files', () => {
    expect(vectors.length).toBeGreaterThan(0)
  })

  it('has unique ids that match the file names, and the required fields', () => {
    const ids = new Set<string>()
    for (const { file, vector } of vectors) {
      expect(`${vector.id}.json`, file).toBe(file)
      expect(ids.has(vector.id), `duplicate id ${vector.id}`).toBe(false)
      ids.add(vector.id)
      for (const key of ['description', 'derivation', 'dataset', 'portfolio', 'options', 'expected'] as const) {
        expect(vector[key], `${vector.id}.${key}`).toBeDefined()
      }
      expect(['ok', 'failure'], vector.id).toContain(vector.expected['status'])
      if (vector.expected['status'] === 'failure') expect(typeof vector.expected['reason'], vector.id).toBe('string')
      expect(vector.derivation.length, `${vector.id} needs a derivation`).toBeGreaterThan(0)
      if (vector.expectedFailure !== undefined) {
        expect(expectedFailureError(vector.expectedFailure), `${vector.id}: expectedFailure`).toBeNull()
      }
      const unknownOptions = Object.keys(vector.options).filter((key) => !OPTION_KEYS.has(key))
      expect(unknownOptions, `${vector.id}: unknown keys in options (a typo here is never checked by anything)`).toEqual([])
      if (vector.expected['status'] === 'ok' && vector.options.fxMode === 'none' && !vector.options.real) {
        for (const key of ['invested', 'contributionUsd', 'contributionCash']) {
          expect(vector.expected[key], `${vector.id}: expected.${key} (money identity)`).toBeDefined()
        }
      }
    }
  })

  for (const { vector } of vectors) {
    it(vector.id, () => {
      const verdict = judge(vector, mismatches(vector))
      expect(verdict.problems, `${vector.id}\n  ${verdict.problems.join('\n  ')}`).toEqual([])
      if (vector.expectedFailure) known.push({ id: vector.id, lines: verdict.documented })
    })
  }

  afterAll(() => {
    if (known.length === 0) return
    const body = known.map((k) => `  ${k.id}\n${k.lines.map((l) => `    ${l}`).join('\n')}`).join('\n')
    console.warn(`golden: ${known.length} documented disagreement(s) between the hand calculation and the engine (README "불일치"):\n${body}`)
  })
})

// The runner's own rule for `expectedFailure`, proven on synthetic cases because no real vector uses it right now.
// Every vector below is a one-asset buy and hold whose true result is value [100, 110, 121], finalValue 121, twrEnd 1.21.
describe('expectedFailure rule', () => {
  const synthetic = (expected: Record<string, unknown>, expectedFailure?: string[]): Vector => ({
    id: 'synthetic',
    description: 'runner self-test',
    derivation: ['100 → 110 → 121'],
    dataset: {
      schemaVersion: 1,
      generatedAt: 'golden-vector',
      dates: ['2023-02-01', '2023-02-02', '2023-02-03'],
      assets: {
        A: {
          returns: [null, 0.1, 0.1],
          distributions: { i: [], y: [] },
          segments: [{ start: '2023-02-01', end: '2023-02-03', level: 'ACTUAL_ETF', sourceId: 'golden:A', sourceLabel: 'A' }],
          actualFrom: '2023-02-01',
        },
      },
      riskFree: { returns: [null, 0, 0], sourceId: 'golden:rf', sourceLabel: 'rf' },
      fx: { usdkrw: [1000, 1000, 1000], sourceLabel: 'fx' },
      cpi: { months: ['2023-02'], values: [100], sourceLabel: 'cpi', seasonallyAdjusted: true },
    },
    portfolio: { id: 'p', name: 'p', weights: { A: 100 } },
    options: {
      start: '2023-02-01',
      end: '2023-02-03',
      dataMode: 'extended',
      initialUsd: 100,
      monthlyContributionUsd: 0,
      rebalance: { kind: 'none' },
      reinvestDistributions: true,
      feeBps: 0,
      slippageBps: 0,
      taxRatePct: 0,
      fxMode: 'none',
      real: false,
    } as BacktestOptions,
    expected,
    expectedFailure,
  })
  const run = (vector: Vector) => judge(vector, mismatches(vector))
  const right = { status: 'ok', value: [100, 110, 121], finalValue: 121, metrics: { twrEnd: 1.21 } }

  it('rejects a malformed expectedFailure: boolean, empty list, empty or non-string path, duplicate', () => {
    expect(expectedFailureError(true)).not.toBeNull()
    expect(expectedFailureError([])).not.toBeNull()
    expect(expectedFailureError([''])).not.toBeNull()
    expect(expectedFailureError([1])).not.toBeNull()
    expect(expectedFailureError(['finalValue', 'finalValue'])).not.toBeNull()
    expect(expectedFailureError(['finalValue', 'metrics.cagr'])).toBeNull()
  })

  it('is unflagged: a correct case passes and a wrong one fails', () => {
    expect(run(synthetic(right)).ok).toBe(true)
    const verdict = run(synthetic({ ...right, finalValue: 999 }))
    expect(verdict.ok).toBe(false)
    expect(verdict.problems).toHaveLength(1)
  })

  it('passes when the mismatching paths are exactly the listed ones', () => {
    const vector = synthetic({ ...right, finalValue: 999, metrics: { twrEnd: 5 } }, ['finalValue', 'metrics.twrEnd'])
    const verdict = run(vector)
    expect(verdict.problems).toEqual([])
    expect(verdict.ok).toBe(true)
    expect(verdict.documented).toHaveLength(2)
  })

  it('fails on a mismatch outside the list (a regression hidden behind a known disagreement)', () => {
    const verdict = run(synthetic({ ...right, finalValue: 999, metrics: { twrEnd: 5 } }, ['finalValue']))
    expect(verdict.ok).toBe(false)
    expect(verdict.problems).toHaveLength(1)
    expect(verdict.problems[0]).toContain('metrics.twrEnd')
    // A wrong element of an array is its own path: the index belongs to the path.
    const element = run(synthetic({ ...right, finalValue: 999, value: [100, 110, 122] }, ['finalValue']))
    expect(element.ok).toBe(false)
    expect(element.problems[0]).toContain('value[2]')
  })

  it('fails when a listed mismatch disappears', () => {
    const verdict = run(synthetic({ ...right, finalValue: 999 }, ['finalValue', 'metrics.twrEnd']))
    expect(verdict.ok).toBe(false)
    expect(verdict.problems).toHaveLength(1)
    expect(verdict.problems[0]).toContain('metrics.twrEnd')
    expect(verdict.problems[0]).toContain('now matches')
    // A flag on a case that fully agrees now is the same failure.
    expect(run(synthetic(right, ['finalValue'])).ok).toBe(false)
  })

  it('counts a missing key and a failed run as mismatches too', () => {
    expect(run(synthetic({ ...right, nonexistentField: 1 }, ['nonexistentField'])).ok).toBe(true)
    const failed = synthetic({ status: 'ok', finalValue: 121 }, ['status', 'finalValue'])
    failed.options = { ...failed.options, initialUsd: -1 }
    expect(run(failed).ok).toBe(true)
  })
})

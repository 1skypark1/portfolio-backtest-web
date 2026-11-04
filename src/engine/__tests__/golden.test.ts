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
  /** Known disagreement between the hand calculation and the engine; documented in the README table. */
  expectedFailure?: boolean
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
function compare(actual: unknown, expected: unknown, path: string, tolerance: Record<string, number> | undefined, out: string[]): void {
  if (out.length >= 12) return
  if (expected === null) {
    if (actual !== null) out.push(`${path}: expected null, got ${JSON.stringify(actual)}`)
    return
  }
  if (typeof expected === 'number') {
    if (typeof actual !== 'number' || !Number.isFinite(actual)) {
      out.push(`${path}: expected ${expected}, got ${String(actual)}`)
      return
    }
    // |a - e| <= tol * max(1, |e|): relative for values of 1 or more, absolute below.
    const tol = toleranceFor(tolerance, path)
    if (Math.abs(actual - expected) > tol * Math.max(1, Math.abs(expected))) out.push(`${path}: expected ${expected}, got ${actual} (tol ${tol})`)
    return
  }
  if (typeof expected === 'string' || typeof expected === 'boolean') {
    if (actual !== expected) out.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    return
  }
  if (Array.isArray(expected)) {
    const list = Array.isArray(actual) ? actual : ArrayBuffer.isView(actual) ? Array.from(actual as unknown as ArrayLike<number>) : null
    if (!list) {
      out.push(`${path}: expected an array, got ${typeof actual}`)
      return
    }
    if (list.length !== expected.length) {
      out.push(`${path}: expected length ${expected.length}, got ${list.length}`)
      return
    }
    expected.forEach((item, i) => compare(list[i], item, `${path}[${i}]`, tolerance, out))
    return
  }
  if (typeof expected === 'object') {
    if (typeof actual !== 'object' || actual === null) {
      out.push(`${path}: expected an object, got ${String(actual)}`)
      return
    }
    for (const [key, value] of Object.entries(expected)) {
      const here = path ? `${path}.${key}` : key
      if (!(key in actual)) out.push(`${here}: missing in the result`)
      else compare((actual as Record<string, unknown>)[key], value, here, tolerance, out)
    }
    return
  }
  out.push(`${path}: unsupported expected value`)
}

function mismatches(vector: Vector): string[] {
  const outcome = runBacktest(vector.dataset, vector.portfolio, vector.options)
  const out: string[] = []
  compare(outcome, vector.expected, '', vector.tolerance, out)
  if (out.length > 0 && outcome.status === 'failure') out.push(`(engine failed with ${outcome.reason}: ${outcome.message})`)
  return out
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
    }
  })

  for (const { vector } of vectors) {
    it(vector.id, () => {
      const out = mismatches(vector)
      if (vector.expectedFailure) {
        // A documented disagreement: report it, but fail if it silently starts to agree so the flag gets removed.
        expect(out.length, `${vector.id} is marked expectedFailure but now matches the hand calculation: remove the flag`).toBeGreaterThan(0)
        known.push({ id: vector.id, lines: out })
        return
      }
      expect(out, `${vector.id}\n  ${out.join('\n  ')}`).toEqual([])
    })
  }

  afterAll(() => {
    if (known.length === 0) return
    const body = known.map((k) => `  ${k.id}\n${k.lines.map((l) => `    ${l}`).join('\n')}`).join('\n')
    console.warn(`golden: ${known.length} documented disagreement(s) between the hand calculation and the engine (README "불일치"):\n${body}`)
  })
})

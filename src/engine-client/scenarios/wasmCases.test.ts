// The shipped wasm engine on the real dataset and the shared case matrix (data/verification/engine_cases.json).
//
// `npm run check:data` cross-checks the NATIVE Rust engine against the independent Python calculator, but the engine the
// browser runs is the wasm build of the same crate, with wasm32's own libm. This suite runs the matrix through that wasm
// build (the same module wasmSetup.ts initialises for the app code) and, when `PBL_WASM_RESULTS_OUTPUT` names a file,
// writes the results as the browser side assembles them (contract section 4: JSON metadata plus typed arrays, the arrays
// written as plain lists) to it. Nothing here converts a result into a comparison record or compares: the last steps
// of `check:data` do that, in one place for every engine:
//
//   run_cases --from-results <file>   reads each result strictly into the Rust result types (a field that is missing
//                                     or unknown fails, naming the case) and writes the protocol record;
//   verify_engine.py --compare        compares that record with the Python calculator, field by field, with the same
//                                     catalog and tolerances as the native engine.
//
// Needs the real dataset (`PBL_REAL_DATA_DIR`, default public/data) and skips without it, like the other real data
// suites. Without `PBL_WASM_RESULTS_OUTPUT` the file is not written and that says so on stderr: a skip is not a pass.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

import type { BacktestOptions, BacktestOutcome, Dataset, Portfolio } from '../../engine/types'
import { hasRealData, loadRealDataset } from '../../test-support/fixtures'
import { runBacktest } from '../../test-support/engine'

declare const process: { env: Record<string, string | undefined>; stderr: { write(text: string): void } }

const CASES_URL = new URL('../../../data/verification/engine_cases.json', import.meta.url).pathname
const RESULTS_OUTPUT = process.env.PBL_WASM_RESULTS_OUTPUT

interface Mutation {
  path: (string | number)[]
  value?: unknown
  delete?: boolean
}
interface Case {
  id: string
  portfolio: Portfolio
  options: BacktestOptions
  mutations?: Mutation[]
}

/** The same edits `run_cases` applies to a copy of the dataset: set by path, or delete. */
function applyMutation(root: unknown, mutation: Mutation): void {
  const { path } = mutation
  let node = root as Record<string | number, unknown>
  for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
  const key = path[path.length - 1]!
  if (Array.isArray(node)) {
    const at = key as number
    if (mutation.delete) node.splice(at, 1)
    else node[at] = mutation.value ?? null
  } else if (mutation.delete) delete node[key]
  else node[key] = mutation.value ?? null
}

function datasetFor(base: Dataset, testCase: Case): Dataset {
  if (!testCase.mutations || testCase.mutations.length === 0) return base
  const copy = structuredClone(base)
  for (const mutation of testCase.mutations) applyMutation(copy, mutation)
  return copy
}

/** The assembled result as JSON: the engine's typed arrays become plain lists, nothing else changes. */
function toJson(outcomes: Record<string, BacktestOutcome>): string {
  return JSON.stringify({ results: outcomes }, (_key, value: unknown) => (ArrayBuffer.isView(value) ? Array.from(value as unknown as ArrayLike<number>) : value))
}

// A run that must write the results never skips for lack of data: the file from an earlier run would be read instead.
it.runIf(RESULTS_OUTPUT !== undefined)('has the real dataset when it is asked to write the wasm results', () => {
  expect(hasRealData, 'PBL_WASM_RESULTS_OUTPUT is set but the real dataset is missing').toBe(true)
})

describe.skipIf(!hasRealData)('the shipped wasm engine on the real dataset', () => {
  let base: Dataset
  let cases: Case[]
  const outcomes: Record<string, BacktestOutcome> = {}

  beforeAll(() => {
    base = loadRealDataset()
    cases = (JSON.parse(readFileSync(CASES_URL, 'utf8')) as { cases: Case[] }).cases
    for (const testCase of cases) outcomes[testCase.id] = runBacktest(datasetFor(base, testCase), testCase.portfolio, testCase.options)
  })

  it('answers every case of the matrix, with a result or a named refusal and never a trap', () => {
    expect(cases.length).toBeGreaterThan(0)
    expect(Object.keys(outcomes)).toHaveLength(cases.length)
    let ok = 0
    for (const [id, outcome] of Object.entries(outcomes)) {
      if (outcome.status === 'ok') {
        ok++
        const { metrics } = outcome
        const numbers = { finalValue: outcome.finalValue, twrEnd: metrics.twrEnd, cagr: metrics.cagr, mdd: metrics.mdd, totalCost: outcome.totalCost, totalTax: outcome.totalTax, invested: outcome.invested, contributionCash: outcome.contributionCash }
        for (const [field, value] of Object.entries(numbers)) expect(Number.isFinite(value), `${id}.${field}`).toBe(true)
        for (const field of ['volatility', 'sharpe', 'sortino', 'calmar', 'mwr'] as const) {
          const value = metrics[field]
          expect(value === null || Number.isFinite(value), `${id}.${field}`).toBe(true)
        }
      } else {
        expect(outcome.status, id).toBe('failure')
        expect(typeof outcome.reason, id).toBe('string')
        expect(outcome.message, id).not.toBe('')
      }
    }
    // Most of the matrix is runnable; the rest is the refusals it exists to pin.
    expect(ok).toBeGreaterThan(cases.length / 2)
    expect(ok).toBeLessThan(cases.length)
  })

  if (!RESULTS_OUTPUT) {
    process.stderr.write('\n[wasmCases] SKIPPED writing the wasm results: PBL_WASM_RESULTS_OUTPUT is not set, so nothing reaches the comparison. `npm run check:data` sets it. A skip is not evidence.\n')
  }
  it.skipIf(!RESULTS_OUTPUT)('writes the assembled results for the strict reader and the Python comparison', () => {
    const target = RESULTS_OUTPUT!
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(`${target}.tmp`, toJson(outcomes))
    renameSync(`${target}.tmp`, target)
  })
})

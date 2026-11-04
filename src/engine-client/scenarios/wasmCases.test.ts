// The shipped wasm engine on the real dataset and the shared case matrix (data/verification/engine_cases.json).
//
// `npm run check:data` cross-checks the NATIVE Rust engine against the independent Python calculator, but the engine the
// browser runs is the wasm build of the same crate, with wasm32's own libm. This suite runs the matrix through that wasm
// build (the same module wasmSetup.ts initialises for the app code) and, when `PBL_RUST_CASES_OUTPUT` names a native
// output file (`cargo run --release -p pbl-engine --bin run_cases -- --out <file>`), compares the two with the tolerances
// of `scripts/verify_engine.py` (relative 1e-9, absolute floor 1e-12; dates, counts and statuses exactly). Measured on
// 288 cases, wasm and native differ by at most 4.7e-15 relative (exp, ln, powf; `mwr` up to 23 ulp).
//
// Both parts need the real dataset (`PBL_REAL_DATA_DIR`, default public/data) and skip without it, like the other real
// data suites. Without `PBL_RUST_CASES_OUTPUT` the comparison part is skipped and says so on stderr: a skip is not a pass.

import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'

import type { BacktestFailure, BacktestOptions, BacktestResult, Dataset, PeriodReturn, Portfolio } from '../../engine/types'
import { hasRealData, loadRealDataset } from '../../test-support/fixtures'
import { runBacktest } from '../../test-support/engine'

declare const process: { env: Record<string, string | undefined>; stderr: { write(text: string): void } }

const CASES_URL = new URL('../../../data/verification/engine_cases.json', import.meta.url).pathname
const NATIVE_OUTPUT = process.env.PBL_RUST_CASES_OUTPUT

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

type Json = Record<string, unknown>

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

function periods(rows: PeriodReturn[]): Json {
  return Object.fromEntries(rows.map((row) => [row.period, row.return]))
}

/** A result in the protocol of `run_cases` and `verify_engine.py`, so that one file format serves every engine. */
function toProtocol(outcome: BacktestResult | BacktestFailure): Json {
  if (outcome.status === 'failure') return { status: 'failure', reason: outcome.reason, message: outcome.message, gaps: outcome.gaps }
  const m = outcome.metrics
  const correlation: Json = {}
  const ids = outcome.correlation.assetIds
  ids.forEach((a, row) => ids.forEach((b, column) => (correlation[`${a}|${b}`] = outcome.correlation.matrix[row]![column])))
  return {
    status: 'ok',
    start: outcome.start,
    end: outcome.end,
    finalValue: outcome.finalValue,
    twrEnd: m.twrEnd,
    cagr: m.cagr,
    volatility: m.volatility,
    mdd: m.mdd,
    mddTroughDate: m.mddTroughDate,
    mddPeakDate: m.mddPeakDate,
    mddRecoveryDate: m.mddRecoveryDate,
    sharpe: m.sharpe,
    sortino: m.sortino,
    calmar: m.calmar,
    tradeCount: outcome.tradeCount,
    totalCost: outcome.totalCost,
    totalTax: outcome.totalTax,
    annualReturns: periods(outcome.annualReturns),
    monthlyReturns: periods(outcome.monthlyReturns),
    mwr: m.mwr,
    invested: outcome.invested,
    longestLosingMonths: m.longestLosingMonths,
    contributionUsd: outcome.contributionUsd,
    contributionCash: outcome.contributionCash,
    correlationMonths: outcome.correlation.months,
    correlation,
    reliabilityByLevel: outcome.reliability.byLevel,
  }
}

const EXACT_FIELDS = ['status', 'start', 'end', 'mddTroughDate', 'mddPeakDate', 'mddRecoveryDate', 'tradeCount', 'longestLosingMonths', 'correlationMonths']
const VALUE_FIELDS = ['finalValue', 'twrEnd', 'cagr', 'volatility', 'mdd', 'sharpe', 'sortino', 'calmar', 'totalCost', 'totalTax', 'mwr', 'invested', 'contributionCash']
const MAP_FIELDS = ['annualReturns', 'monthlyReturns', 'contributionUsd', 'correlation', 'reliabilityByLevel']

const RELATIVE_TOLERANCE = 1e-9
const ABSOLUTE_FLOOR = 1e-12

/** `scripts/verify_engine.py` `values_match`; two nulls agree, a null and a number do not. */
function valuesMatch(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null)
  if (typeof a !== 'number' || typeof b !== 'number') return false
  return Math.abs(a - b) <= Math.max(RELATIVE_TOLERANCE * Math.max(Math.abs(a), Math.abs(b)), ABSOLUTE_FLOOR)
}

/** Differences between two outputs of the same case, as `verify_engine.py` `compare_results` finds them. */
function compareCase(id: string, wasm: Json, native: Json): string[] {
  const out: string[] = []
  if (wasm.status !== native.status) return [`${id}.status: wasm=${String(wasm.status)} native=${String(native.status)}`]
  if (wasm.status === 'failure') return wasm.reason === native.reason ? [] : [`${id}.reason: wasm=${String(wasm.reason)} native=${String(native.reason)}`]
  for (const field of EXACT_FIELDS) if (wasm[field] !== native[field]) out.push(`${id}.${field}: wasm=${String(wasm[field])} native=${String(native[field])}`)
  for (const field of VALUE_FIELDS) if (!valuesMatch(wasm[field], native[field])) out.push(`${id}.${field}: wasm=${String(wasm[field])} native=${String(native[field])}`)
  for (const field of MAP_FIELDS) {
    const a = (wasm[field] ?? {}) as Json
    const b = (native[field] ?? {}) as Json
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!(key in a) || !(key in b)) out.push(`${id}.${field}.${key}: missing from ${key in a ? 'native' : 'wasm'}`)
      else if (!valuesMatch(a[key], b[key])) out.push(`${id}.${field}.${key}: wasm=${String(a[key])} native=${String(b[key])}`)
    }
  }
  return out
}

describe('the tolerance rules', () => {
  it('follow verify_engine.py: relative 1e-9, an absolute floor, nulls only against nulls', () => {
    expect(valuesMatch(100, 100 * (1 + 5e-10))).toBe(true)
    expect(valuesMatch(100, 100 * (1 + 2e-9))).toBe(false)
    expect(valuesMatch(0, 1e-14)).toBe(true)
    expect(valuesMatch(0, 1e-9)).toBe(false)
    expect(valuesMatch(null, null)).toBe(true)
    expect(valuesMatch(null, 0)).toBe(false)
  })

  it('compare a failure by its reason only, and anything else field by field', () => {
    const failure = (reason: string, message: string): Json => ({ status: 'failure', reason, message, gaps: [] })
    expect(compareCase('c', failure('null_gap', 'a'), failure('null_gap', 'b'))).toEqual([])
    expect(compareCase('c', failure('null_gap', 'a'), failure('empty_range', 'a'))).toHaveLength(1)
    const ok = (cagr: number): Json => ({ status: 'ok', cagr, annualReturns: { '2000': 0.1 } })
    expect(compareCase('c', ok(0.5), ok(0.5))).toEqual([])
    expect(compareCase('c', ok(0.5), ok(0.6))).toEqual(['c.cagr: wasm=0.5 native=0.6'])
    expect(compareCase('c', { status: 'ok', annualReturns: { '2000': 0.1 } }, { status: 'ok', annualReturns: {} })).toEqual(['c.annualReturns.2000: missing from native'])
  })
})

describe.skipIf(!hasRealData)('the shipped wasm engine on the real dataset', () => {
  let base: Dataset
  let cases: Case[]
  const wasmOutput = new Map<string, Json>()

  beforeAll(() => {
    base = loadRealDataset()
    cases = (JSON.parse(readFileSync(CASES_URL, 'utf8')) as { cases: Case[] }).cases
    for (const testCase of cases) wasmOutput.set(testCase.id, toProtocol(runBacktest(datasetFor(base, testCase), testCase.portfolio, testCase.options)))
  })

  it('answers every case of the matrix, with a result or a named refusal and never a trap', () => {
    expect(cases.length).toBeGreaterThan(0)
    expect(wasmOutput.size).toBe(cases.length)
    let ok = 0
    for (const [id, output] of wasmOutput) {
      if (output.status === 'ok') {
        ok++
        for (const field of VALUE_FIELDS) {
          const value = output[field]
          expect(value === null || (typeof value === 'number' && Number.isFinite(value)), `${id}.${field}`).toBe(true)
        }
      } else {
        expect(output.status, id).toBe('failure')
        expect(typeof output.reason, id).toBe('string')
        expect(String(output.message), id).not.toBe('')
      }
    }
    // Most of the matrix is runnable; the rest is the refusals it exists to pin.
    expect(ok).toBeGreaterThan(cases.length / 2)
    expect(ok).toBeLessThan(cases.length)
  })

  if (!NATIVE_OUTPUT) {
    process.stderr.write('\n[wasmCases] SKIPPED the wasm-versus-native comparison: PBL_RUST_CASES_OUTPUT is not set. Make the native output with `cargo run --release -p pbl-engine --bin run_cases -- --out <file>` and set it to that path. A skip is not evidence.\n')
  }
  it.skipIf(!NATIVE_OUTPUT)('agrees with the native Rust engine on every case, within verify_engine.py tolerances', () => {
    const native = (JSON.parse(readFileSync(NATIVE_OUTPUT!, 'utf8')) as { results: Record<string, Json> }).results
    const differences: string[] = []
    let compared = 0
    for (const testCase of cases) {
      const theirs = native[testCase.id]
      if (!theirs) {
        differences.push(`${testCase.id}: missing from the native output`)
        continue
      }
      compared++
      differences.push(...compareCase(testCase.id, wasmOutput.get(testCase.id)!, theirs))
    }
    for (const id of Object.keys(native)) if (!wasmOutput.has(id)) differences.push(`${id}: in the native output but not in the case matrix`)
    expect(compared, 'cases compared').toBe(cases.length)
    expect(differences.slice(0, 20)).toEqual([])
  })
})

// Runs the shared case matrix through the TS engine for cross-checking against an independent calculator.
// Usage: npx tsx scripts/run_engine_cases.ts [--cases <path>] [--out <path>] [--data <path>]
// Writes full-precision JSON atomically.

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { runBacktest, type BacktestOptions, type BacktestOutcome, type BacktestResult, type Dataset, type PeriodReturn, type Portfolio } from '../src/engine/index'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function argument(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`)
  return at >= 0 && process.argv[at + 1] ? process.argv[at + 1]! : join(ROOT, fallback)
}

function periodRecord(rows: PeriodReturn[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const row of rows) out[row.period] = row.return
  return out
}

/** The correlation matrix as `a|b` keys, so it compares like any other map. */
function correlationRecord(outcome: BacktestResult): Record<string, number | null> {
  const { assetIds, matrix } = outcome.correlation
  const out: Record<string, number | null> = {}
  assetIds.forEach((a, row) => {
    assetIds.forEach((b, column) => {
      out[`${a}|${b}`] = matrix[row]![column]!
    })
  })
  return out
}

interface Mutation {
  path: (string | number)[]
  value?: unknown
  delete?: boolean
}

/** A deep copy with each mutation applied. The input may be frozen; the copy is not. */
function withMutations(dataset: Dataset, mutations: Mutation[]): Dataset {
  const copy = structuredClone(dataset)
  for (const mutation of mutations) {
    let node = copy as unknown as Record<string | number, unknown>
    for (const key of mutation.path.slice(0, -1)) node = node[key] as Record<string | number, unknown>
    const last = mutation.path[mutation.path.length - 1]!
    if (!mutation.delete) node[last] = mutation.value
    else if (Array.isArray(node)) node.splice(last as number, 1)
    else delete node[last]
  }
  return copy
}

function toProtocol(outcome: BacktestOutcome): Record<string, unknown> {
  if (outcome.status === 'failure') {
    return { status: 'failure', reason: outcome.reason, message: outcome.message, gaps: outcome.gaps }
  }
  const m = outcome.metrics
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
    annualReturns: periodRecord(outcome.annualReturns),
    monthlyReturns: periodRecord(outcome.monthlyReturns),
    mwr: m.mwr,
    invested: outcome.invested,
    longestLosingMonths: m.longestLosingMonths,
    contributionUsd: outcome.contributionUsd,
    contributionCash: outcome.contributionCash,
    correlationMonths: outcome.correlation.months,
    correlation: correlationRecord(outcome),
    reliabilityByLevel: outcome.reliability.byLevel,
  }
}

function main(): void {
  const casesPath = argument('cases', 'data/verification/engine_cases.json')
  const outPath = argument('out', 'data/verification/engine_output_ts.json')
  const dataPath = argument('data', 'public/data/dataset.json')
  if (!existsSync(casesPath)) {
    console.error(`case matrix not found: ${casesPath}`)
    process.exit(1)
  }
  const dataset = JSON.parse(readFileSync(dataPath, 'utf8')) as Dataset
  const { cases } = JSON.parse(readFileSync(casesPath, 'utf8')) as {
    cases: { id: string; portfolio: Portfolio; options: BacktestOptions; mutations?: Mutation[] }[]
  }

  const results: Record<string, unknown> = {}
  let ok = 0
  for (const { id, portfolio, options, mutations } of cases) {
    const outcome = runBacktest(mutations ? withMutations(dataset, mutations) : dataset, portfolio, options)
    if (outcome.status === 'ok') ok++
    results[id] = toProtocol(outcome)
  }

  const temp = `${outPath}.tmp`
  writeFileSync(temp, `${JSON.stringify({ results }, null, 1)}\n`)
  renameSync(temp, outPath)
  console.log(`${cases.length} cases, ${ok} ok, ${cases.length - ok} failure. Wrote ${outPath}`)
}

main()

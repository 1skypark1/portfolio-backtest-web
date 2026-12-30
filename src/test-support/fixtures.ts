// Test fixtures. Numbers in the test files are worked out by hand and stated in comments next to the assertion.

import { existsSync, readFileSync } from 'node:fs'
import { expect } from 'vitest'

import type { BacktestFailure, BacktestOptions, BacktestOutcome, BacktestResult, Dataset, Portfolio, Segment } from '../engine/types'
import type { PortfolioDraft } from '../state/types'

export interface FixtureAsset {
  returns: (number | null)[]
  dist?: Record<number, number>
  actualFrom?: string | null
  segments?: Segment[]
}

export interface FixtureInput {
  dates: string[]
  assets: Record<string, (number | null)[] | FixtureAsset>
  riskFree?: (number | null)[]
  fx?: (number | null)[]
  cpiMonths?: string[]
  cpiValues?: number[]
}

export function makeDataset(input: FixtureInput): Dataset {
  const n = input.dates.length
  const first = input.dates[0]!
  const last = input.dates[n - 1]!
  const assets: Dataset['assets'] = {}
  for (const [id, raw] of Object.entries(input.assets)) {
    const asset: FixtureAsset = Array.isArray(raw) ? { returns: raw } : raw
    const dist = asset.dist ?? {}
    const index = Object.keys(dist).map(Number)
    assets[id] = {
      returns: asset.returns,
      distributions: { i: index, y: index.map((i) => dist[i]!) },
      segments: asset.segments ?? [{ start: first, end: last, level: 'ACTUAL_ETF', sourceId: `test:${id}`, sourceLabel: id }],
      actualFrom: asset.actualFrom === undefined ? first : asset.actualFrom,
    }
  }
  return {
    schemaVersion: 1,
    generatedAt: 'fixture',
    dates: input.dates,
    assets,
    riskFree: { returns: input.riskFree ?? [null, ...new Array<number>(n - 1).fill(0)], sourceId: 'test:rf', sourceLabel: 'rf' },
    fx: { usdkrw: input.fx ?? new Array<number>(n).fill(1000), sourceLabel: 'fx' },
    cpi: {
      months: input.cpiMonths ?? [first.slice(0, 7)],
      values: input.cpiValues ?? [100],
      sourceLabel: 'cpi',
      seasonallyAdjusted: true,
    },
  }
}

export function options(overrides: Partial<BacktestOptions> = {}): BacktestOptions {
  return {
    start: '1990-01-01',
    end: '2099-12-31',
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
    ...overrides,
  }
}

export function portfolio(weights: Record<string, number>, overrides: Partial<Portfolio> = {}): Portfolio {
  return { id: 'p', name: 'p', weights, ...overrides }
}

export const makeDraft = (id: string, assets: Record<string, number>): PortfolioDraft => ({
  id,
  name: id,
  nameIsAuto: false,
  colorSlot: 0,
  assets: Object.entries(assets).map(([asset, weight]) => ({ id: asset, weight })),
})

export function ok(outcome: BacktestOutcome): BacktestResult {
  if (outcome.status !== 'ok') throw new Error(`expected a result, got ${outcome.reason}: ${outcome.message}`)
  return outcome
}

export function failed(outcome: BacktestOutcome): BacktestFailure {
  if (outcome.status !== 'failure') throw new Error('expected a failure, got a result')
  return outcome
}

export function last(values: Float64Array | number[]): number {
  return values[values.length - 1]!
}

export function expectClose(actual: number, expected: number, tolerance = 1e-9): void {
  expect(Math.abs(actual - expected), `${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance)
}

declare const process: { env: Record<string, string | undefined> }

/** `PBL_REAL_DATA_DIR` points the real-data suites at another checkout's public/data (read only). */
const DATASET_URL = process.env.PBL_REAL_DATA_DIR ? `${process.env.PBL_REAL_DATA_DIR}/dataset.json` : new URL('../../public/data/dataset.json', import.meta.url).pathname
const PUBLISHED_URL = new URL('../../data/verification/published_returns.json', import.meta.url).pathname

/** `public/data` is gitignored, so real-data suites skip where it has not been generated. */
export const hasRealData = existsSync(DATASET_URL)

let realDataset: Dataset | null = null
export function loadRealDataset(): Dataset {
  return (realDataset ??= JSON.parse(readFileSync(DATASET_URL, 'utf8')) as Dataset)
}

export function loadPublishedPct(assetId: string): Record<string, number> {
  const published = JSON.parse(readFileSync(PUBLISHED_URL, 'utf8')) as {
    assets: Record<string, { returnsPct: Record<string, number> }>
  }
  return published.assets[assetId]!.returnsPct
}

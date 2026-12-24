// The shipped wasm engine on the forecast case matrix (vectors/forecast-crosscheck/cases.json, CONTRACT section 10).
//
// It writes each outcome as the app receives it to `PBL_FORECAST_WASM_OUTPUT`. Nothing is compared here:
// `scripts/verify_forecast.py --compare` does that against the independent calculator and the native engine, the same
// way for every engine. `npm run check:data` sets the variable on the real dataset; tests/test_forecast_crosscheck.py
// sets it with a synthetic one (`PBL_FORECAST_DATASET`).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, it } from 'vitest'

import type { ForecastOptions, LifePlan } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { loadRealDataset } from '../../test-support/fixtures'
import { createWasmEngine } from '../wasmEngine'
import { mutated, type Mutation } from './caseMutations'

declare const process: { env: Record<string, string | undefined>; stderr: { write(text: string): void } }

const CASES_URL = new URL('../../../vectors/forecast-crosscheck/cases.json', import.meta.url).pathname
const OUTPUT = process.env.PBL_FORECAST_WASM_OUTPUT
const DATASET = process.env.PBL_FORECAST_DATASET

interface Case {
  id: string
  plan: LifePlan
  options: ForecastOptions
  mutations?: Mutation[]
}

if (!OUTPUT) {
  process.stderr.write('\n[wasmForecastCases] SKIPPED: PBL_FORECAST_WASM_OUTPUT is not set, so nothing reaches the comparison. `npm run check:data` sets it. A skip is not evidence.\n')
}

it.skipIf(!OUTPUT)('writes the wasm outcomes of the forecast matrix for the Python comparison', { timeout: 120_000 }, async () => {
  const base: Dataset = DATASET ? (JSON.parse(readFileSync(DATASET, 'utf8')) as Dataset) : loadRealDataset()
  const { cases } = JSON.parse(readFileSync(CASES_URL, 'utf8')) as { cases: Case[] }
  expect(cases.length).toBeGreaterThan(0)
  const engine = createWasmEngine()
  let loaded: Dataset | undefined
  const results: Record<string, unknown> = {}
  for (const testCase of cases) {
    const dataset = mutated(base, testCase.mutations)
    if (dataset !== loaded) {
      await engine.load(dataset)
      loaded = dataset
    }
    results[testCase.id] = await engine.forecast!(testCase.plan, testCase.options)
  }
  const target = OUTPUT!
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(`${target}.tmp`, JSON.stringify({ results }))
  renameSync(`${target}.tmp`, target)
})

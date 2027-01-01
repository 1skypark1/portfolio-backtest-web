// The shipped wasm engine on the forecast case matrix (vectors/forecast-crosscheck/cases.json, CONTRACT section 10).
//
// It writes each outcome as the app receives it to `PBL_FORECAST_WASM_OUTPUT`, and to `PBL_FORECAST_SHARDED_OUTPUT` the
// same outcomes with the base plan's retirement search taken from the app's sharded path (`createSearchWorkers`, whose split search a
// device with more than one core uses). Nothing is compared with a reference here:
// `scripts/verify_forecast.py --compare` does that against the independent calculator and the native engine, the same
// way for every engine. `npm run check:data` sets the variable on the real dataset; tests/test_forecast_crosscheck.py
// sets it with a synthetic one (`PBL_FORECAST_DATASET`).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { expect, it, vi } from 'vitest'

import type { ForecastOptions, ForecastOutcome, LifePlan } from '../../engine/forecastTypes'
import type { Dataset } from '../../engine/types'
import { loadRealDataset } from '../../test-support/fixtures'
import { EngineClient } from '../client'
import { inProcessTransport } from '../inProcess'
import { createSearchWorkers } from '../search'
import { createWasmEngine } from '../wasmEngine'
import { mutated, type Mutation } from './caseMutations'

declare const process: { env: Record<string, string | undefined>; stderr: { write(text: string): void } }

const CASES_URL = new URL('../../../vectors/forecast-crosscheck/cases.json', import.meta.url).pathname
const OUTPUT = process.env.PBL_FORECAST_WASM_OUTPUT
const SHARDED_OUTPUT = process.env.PBL_FORECAST_SHARDED_OUTPUT
const DATASET = process.env.PBL_FORECAST_DATASET

/** As many as the app's pool has at most. */
const WORKERS = 4

interface Case {
  id: string
  plan: LifePlan
  options: ForecastOptions
  mutations?: Mutation[]
}

if (!OUTPUT) {
  process.stderr.write('\n[wasmForecastCases] SKIPPED: PBL_FORECAST_WASM_OUTPUT is not set, so nothing reaches the comparison. `npm run check:data` sets it. A skip is not evidence.\n')
}

function write(target: string, results: Record<string, unknown>): void {
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(`${target}.tmp`, JSON.stringify({ results }))
  renameSync(`${target}.tmp`, target)
}

it.skipIf(!OUTPUT)('writes the wasm outcomes of the forecast matrix for the Python comparison', { timeout: 600_000 }, async () => {
  const base: Dataset = DATASET ? (JSON.parse(readFileSync(DATASET, 'utf8')) as Dataset) : loadRealDataset()
  const { cases } = JSON.parse(readFileSync(CASES_URL, 'utf8')) as { cases: Case[] }
  expect(cases.length).toBeGreaterThan(0)
  expect(SHARDED_OUTPUT, 'PBL_FORECAST_SHARDED_OUTPUT is set together with PBL_FORECAST_WASM_OUTPUT').toBeTruthy()
  // The app's search module with four cores, on in-process engines.
  const searchWorkers = createSearchWorkers(
    () => WORKERS,
    () => new EngineClient({ transport: inProcessTransport(), mode: 'in-process', timeoutMs: 0 }),
  )
  const shardCalls = vi.spyOn(EngineClient.prototype, 'searchShard')
  const sharded: Record<string, unknown> = {}
  let split = 0
  const engine = createWasmEngine()
  let loaded: Dataset | undefined
  const results: Record<string, unknown> = {}
  for (const testCase of cases) {
    const dataset = mutated(base, testCase.mutations)
    if (dataset !== loaded) {
      await engine.load(dataset)
      loaded = dataset
    }
    const whole: ForecastOutcome = await engine.forecast!(testCase.plan, testCase.options)
    results[testCase.id] = whole
    sharded[testCase.id] = whole
    // Every case that asks for a search, the refused ones too: also one whose request is not a boolean.
    const asked: unknown = testCase.options.retirementSearch
    if (asked === undefined || asked === false) continue
    shardCalls.mockClear()
    const reply = await searchWorkers.search(dataset, testCase.plan, testCase.options).reply
    const shards = shardCalls.mock.calls.length
    if (reply.status === 'stale') throw new Error(`${testCase.id}: the sharded search went stale`)
    if (whole.status === 'failure') {
      expect(reply, testCase.id).toEqual({ status: 'failure', message: whole.message })
      continue
    }
    if (reply.status !== 'ok') throw new Error(`${testCase.id}: the sharded search refused: ${reply.message}`)
    expect(shards, `${testCase.id}: shards`).toBeGreaterThan(1)
    split++
    const { base: run } = whole
    sharded[testCase.id] = { ...whole, base: { ...run, main: { ...run.main, retirement: reply.main }, lowered: { ...run.lowered, retirement: reply.lowered } } }
  }
  expect(split, 'cases searched in shards').toBeGreaterThan(0)
  write(OUTPUT!, results)
  write(SHARDED_OUTPUT!, sharded)
})

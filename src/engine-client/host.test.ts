import { describe, expect, it } from 'vitest'
import { datasetShapeError } from '../data/datasetCheck'
import { makeDataset } from '../test-support/fixtures'
import type { BacktestOptions, CompareResult, Dataset, Portfolio } from '../engine/types'
import { DEFAULT_SETTINGS } from '../state/defaults'
import type { PortfolioDraft, Settings } from '../state/types'
import { createHost } from './host'
import { collectTransferables } from './transfer'
import { createWasmEngine } from './wasmEngine'
import { EngineCrashedError, type EngineApi, type FromWorker } from './types'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, 0] } })
const drafts: PortfolioDraft[] = [{ id: 'p', name: 'p', nameIsAuto: false, colorSlot: 0, assets: [{ id: 'A', weight: 100 }] }]
const settings: Settings = { ...DEFAULT_SETTINGS, periodPreset: 'all', rebalance: { kind: 'none' }, inputCurrency: 'USD', displayCurrency: 'USD', initialAmount: 1000 }

interface Captured {
  replies: { message: FromWorker; transfer: Transferable[] }[]
  reply(message: FromWorker, transfer: Transferable[]): void
}

function capture(): Captured {
  const replies: Captured['replies'] = []
  return { replies, reply: (message, transfer) => void replies.push({ message, transfer }) }
}

describe('the engine host', () => {
  it('answers a run with the whole comparison, results transferable', async () => {
    const out = capture()
    const host = createHost(createWasmEngine(), out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 7, drafts, settings })
    const [only] = out.replies
    expect(only!.message).toMatchObject({ type: 'result', id: 7 })
    if (only!.message.type !== 'result') return
    expect(only!.message.run.results[0]!.finalValue).toBeCloseTo(1100, 9)
    expect(only!.message.run.conversion.initialUsd).toBe(1000)
    // value, twr, drawdown, dailyReturns, weights and cashWeight, each on its own buffer.
    expect(only!.transfer).toHaveLength(6)
  })

  it('moves the arrays for real: the receiver gets the values, the sender gives them up', async () => {
    const out = capture()
    const host = createHost(createWasmEngine(), out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 1, drafts, settings })
    const { message, transfer } = out.replies[0]!
    if (message.type !== 'result') throw new Error('expected a result')
    const original = message.run.results[0]!.value
    const expected = [...original]
    const received = structuredClone(message, { transfer }) as typeof message
    expect(original.length).toBe(0)
    expect([...received.run.results[0]!.value]).toEqual(expected)
    expect(received.run.results[0]!.value).toBeInstanceOf(Float64Array)
  })

  it('does not transfer when the engine does not say its results are its own', async () => {
    const out = capture()
    const inner = createWasmEngine()
    const engine: EngineApi = { load: (d) => inner.load(d), compare: (p, o) => inner.compare(p, o) }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 1, drafts, settings })
    expect(out.replies[0]!.transfer).toEqual([])
  })

  it('answers raw comparison jobs in order, results transferable', async () => {
    const out = capture()
    const host = createHost(createWasmEngine(), out.reply)
    await host({ type: 'load', dataset })
    const opts = { start: '2020-01-02', end: '2020-01-06', dataMode: 'extended', initialUsd: 100, monthlyContributionUsd: 0, rebalance: { kind: 'none' }, reinvestDistributions: true, feeBps: 0, slippageBps: 0, taxRatePct: 0, fxMode: 'none', real: false } satisfies BacktestOptions
    const job = (id: string): { portfolios: Portfolio[]; options: BacktestOptions } => ({ portfolios: [{ id, name: id, weights: { A: 100 } }], options: opts })
    await host({ type: 'compare', id: 4, jobs: [job('first'), job('second')] })
    const [only] = out.replies
    expect(only!.message).toMatchObject({ type: 'compared', id: 4 })
    if (only!.message.type !== 'compared') return
    expect(only!.message.results.map((r) => r.results[0]!.portfolioId)).toEqual(['first', 'second'])
    expect(only!.message.results[0]!.results[0]!.finalValue).toBeCloseTo(110, 9)
    expect(only!.transfer).toHaveLength(12)
  })

  it('handles requests in arrival order even when load is slow', async () => {
    const out = capture()
    const inner = createWasmEngine()
    const engine: EngineApi = {
      load: async (d) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        inner.load(d)
      },
      compare: (p: Portfolio[], o: BacktestOptions): CompareResult | Promise<CompareResult> => inner.compare(p, o),
    }
    const host = createHost(engine, out.reply)
    void host({ type: 'load', dataset })
    await host({ type: 'run', id: 1, drafts, settings })
    expect(out.replies[0]!.message).toMatchObject({ type: 'result', id: 1 })
  })

  it('reports a run that throws, in Korean, and keeps serving', async () => {
    const out = capture()
    let calls = 0
    const inner = createWasmEngine()
    const engine: EngineApi = {
      load: (d) => inner.load(d),
      compare: (p, o) => {
        if (++calls === 1) throw new Error('boom')
        return inner.compare(p, o)
      },
    }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 1, drafts, settings })
    await host({ type: 'run', id: 2, drafts, settings })
    expect(out.replies[0]!.message).toMatchObject({ type: 'error', id: 1 })
    expect((out.replies[0]!.message as { message: string }).message).toContain('boom')
    expect(out.replies[1]!.message).toMatchObject({ type: 'result', id: 2 })
  })

  it('refuses a run before any dataset arrived, and says why when the load failed', async () => {
    const out = capture()
    const host = createHost(createWasmEngine(), out.reply)
    await host({ type: 'run', id: 1, drafts, settings })
    expect(out.replies[0]!.message).toMatchObject({ type: 'error', id: 1 })

    const broken: EngineApi = {
      load: () => {
        throw new Error('bad wasm')
      },
      compare: () => {
        throw new Error('unreachable')
      },
    }
    const out2 = capture()
    const host2 = createHost(broken, out2.reply)
    await host2({ type: 'load', dataset: {} as Dataset })
    await host2({ type: 'run', id: 1, drafts, settings })
    expect((out2.replies[0]!.message as { message: string }).message).toContain('bad wasm')
  })

  it('reads a copy of the frozen dataset the app holds', async () => {
    const out = capture()
    const host = createHost(createWasmEngine(), out.reply)
    // The app's dataset is frozen once the engine has seen it. A structured clone is the worker's own, plain copy.
    const frozen = makeDataset({ dates, assets: { A: [null, 0.1, 0] } })
    expect(await datasetShapeError(frozen)).toBeNull()
    expect(Object.isFrozen(frozen.dates)).toBe(true)
    const copy = structuredClone(frozen)
    expect(Object.isFrozen(copy.dates)).toBe(false)
    await host({ type: 'load', dataset: copy })
    await host({ type: 'run', id: 1, drafts, settings })
    expect(out.replies[0]!.message.type).toBe('result')
  })
})

describe('collecting transferables', () => {
  it('takes whole buffers, once, and leaves views and shared buffers to be copied', () => {
    const whole = new Float64Array(4)
    const shared = new Float64Array(8)
    const view = shared.subarray(0, 4)
    const twice = new Float64Array(2)
    const found = collectTransferables({ a: whole, nested: [{ b: view }], c: twice, d: twice, e: new Int32Array(0) })
    expect(found).toContain(whole.buffer)
    expect(found).not.toContain(shared.buffer)
    expect(found).not.toContain(twice.buffer)
    expect(found).toHaveLength(2)
  })

  it('survives a cycle', () => {
    const node: Record<string, unknown> = { values: new Float64Array(1) }
    node.self = node
    expect(collectTransferables(node)).toHaveLength(1)
  })
})

describe('the host when the engine goes wrong', () => {
  const inner = () => createWasmEngine()

  it('reports a crash as fatal, so the client replaces the worker', async () => {
    const out = capture()
    const real = inner()
    let crash = false
    const engine: EngineApi = {
      load: (d) => real.load(d),
      compare: (p, o) => {
        if (crash) throw new EngineCrashedError('계산 엔진이 비정상 종료했습니다.')
        return real.compare(p, o)
      },
    }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    crash = true
    await host({ type: 'run', id: 3, drafts, settings })
    expect(out.replies[0]!.message).toEqual({ type: 'error', id: 3, message: '계산 엔진이 비정상 종료했습니다.', fatal: true })
    await host({ type: 'compare', id: 4, jobs: [] })
    expect(out.replies[1]!.message).toMatchObject({ type: 'compared', id: 4 })
  })

  it('reports a crash during compare as fatal too', async () => {
    const out = capture()
    const engine: EngineApi = {
      load: () => undefined,
      compare: () => {
        throw new EngineCrashedError('계산 엔진이 비정상 종료했습니다.')
      },
    }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'compare', id: 5, jobs: [{ portfolios: [], options: {} as BacktestOptions }] })
    expect(out.replies[0]!.message).toMatchObject({ type: 'error', id: 5, fatal: true })
  })

  it('says the dataset was lost when its load failed, without calling the worker dead', async () => {
    const out = capture()
    const engine: EngineApi = {
      load: () => {
        throw new Error('wasm failed to start')
      },
      compare: () => {
        throw new Error('unreachable')
      },
    }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 8, drafts, settings })
    const [only] = out.replies
    expect(only!.message).toMatchObject({ type: 'error', id: 8, datasetLost: true })
    expect(only!.message.type === 'error' && only!.message.message).toContain('wasm failed to start')
    expect(only!.message.type === 'error' && only!.message.fatal).toBeUndefined()
  })

  it('treats a crash while loading as fatal', async () => {
    const out = capture()
    const engine: EngineApi = {
      load: () => {
        throw new EngineCrashedError('계산 엔진이 비정상 종료했습니다.')
      },
      compare: () => {
        throw new Error('unreachable')
      },
    }
    const host = createHost(engine, out.reply)
    await host({ type: 'load', dataset })
    await host({ type: 'run', id: 9, drafts, settings })
    expect(out.replies[0]!.message).toMatchObject({ type: 'error', id: 9, fatal: true, datasetLost: true })
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import type { ComparisonRun } from '../state/runComparison'
import type { PortfolioDraft, Settings } from '../state/types'
import { DEFAULT_SETTINGS } from '../state/defaults'
import { ABORT_GRACE_MS, EngineClient } from './client'
import { inProcessTransport } from './inProcess'
import { fakeHost } from './testing'
import { EngineCrashedError, type EngineApi, type TransportFactory } from './types'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, 0] } })
const draft = (id: string): PortfolioDraft => ({ id, name: id, nameIsAuto: false, colorSlot: 0, assets: [{ id: 'A', weight: 100 }] })
const settings: Settings = { ...DEFAULT_SETTINGS, periodPreset: 'all', rebalance: { kind: 'none' }, inputCurrency: 'USD', displayCurrency: 'USD', initialAmount: 1000 }
const run = (tag: string): ComparisonRun => ({ start: tag, end: tag, results: [], failures: [], warnings: [], conversion: {} as never, elapsedMs: 0 })

afterEach(() => vi.useRealTimers())

describe('requests', () => {
  it('sends the dataset once, then only the runs', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const first = client.run(dataset, [draft('p')], settings)
    host.reply({ type: 'result', id: 1, run: run('1') })
    await first
    const second = client.run(dataset, [draft('p')], settings)
    host.reply({ type: 'result', id: 2, run: run('2') })
    await second
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'run', 'run'])
    const other = makeDataset({ dates, assets: { A: [null, 0, 0] } })
    void client.run(other, [draft('p')], settings)
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'run', 'run', 'load', 'run'])
  })

  it('keeps one request in flight and drops the ones that were replaced while it ran', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    const b = client.run(dataset, [draft('b')], settings)
    const c = client.run(dataset, [draft('c')], settings)
    // Only the first went out; b was replaced by c before it could.
    expect(host.transports[0]!.posted.filter((m) => m.type === 'run')).toHaveLength(1)
    await expect(b).resolves.toEqual({ status: 'stale' })
    host.reply({ type: 'result', id: 1, run: run('a') })
    await expect(a).resolves.toMatchObject({ status: 'ok' })
    const sent = host.transports[0]!.posted.filter((m) => m.type === 'run')
    expect(sent.map((m) => (m as { id: number }).id)).toEqual([1, 3])
    host.reply({ type: 'result', id: 3, run: run('c') })
    await expect(c).resolves.toMatchObject({ status: 'ok', run: { start: 'c' } })
  })

  it('ignores a reply for a request it is not waiting on', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'result', id: 99, run: run('ghost') })
    host.reply({ type: 'result', id: 1, run: run('a') })
    await expect(a).resolves.toMatchObject({ run: { start: 'a' } })
  })

  it('answers the main run before a waiting preview', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    void client.run(dataset, [draft('busy')], settings)
    void client.run(dataset, [draft('preview')], settings, 'preview')
    void client.run(dataset, [draft('main')], settings)
    host.reply({ type: 'result', id: 1, run: run('busy') })
    const runs = host.transports[0]!.posted.filter((m) => m.type === 'run') as { id: number; drafts: PortfolioDraft[] }[]
    expect(runs.map((m) => m.drafts[0]!.id)).toEqual(['busy', 'main'])
  })
})

describe('raw comparison requests', () => {
  const job = { portfolios: [{ id: 'p', name: 'p', weights: { A: 100 } }], options: {} as never }
  const answer = (tag: string) => [{ start: tag, end: tag, results: [], failures: [], warnings: [] }]

  it('goes out as one message, answers with every job in order, and shares the dataset load', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const asked = client.compare(dataset, [job, job], 'sensitivity')
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'compare'])
    expect(host.transports[0]!.posted[1]).toMatchObject({ type: 'compare', id: 1, jobs: [job, job] })
    host.reply({ type: 'compared', id: 1, results: answer('x') })
    await expect(asked).resolves.toEqual({ status: 'ok', results: answer('x') })
  })

  it('waits behind the screen run, and a newer request on its channel replaces it', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const main = client.run(dataset, [draft('a')], settings)
    const first = client.compare(dataset, [job], 'sensitivity')
    const second = client.compare(dataset, [job], 'sensitivity')
    await expect(first).resolves.toEqual({ status: 'stale' })
    host.reply({ type: 'result', id: 1, run: run('main') })
    await main
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'run', 'compare'])
    host.reply({ type: 'compared', id: 3, results: answer('second') })
    await expect(second).resolves.toMatchObject({ status: 'ok' })
  })

  it('rejects a reply of the wrong kind instead of leaving the request hanging', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const asked = client.compare(dataset, [job], 'sensitivity')
    host.reply({ type: 'result', id: 1, run: run('wrong') })
    await expect(asked).rejects.toThrow('다른 종류의 응답')
  })
})

describe('failures are surfaced, never swallowed', () => {
  it('rejects a run the worker reports as failed and stays usable', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'error', id: 1, message: '계산에 실패했습니다: 테스트' })
    await expect(a).rejects.toThrow('테스트')
    const b = client.run(dataset, [draft('b')], settings)
    host.reply({ type: 'result', id: 2, run: run('b') })
    await expect(b).resolves.toMatchObject({ status: 'ok' })
    expect(host.transports).toHaveLength(1)
  })

  it('rejects everything pending when the worker dies, and starts a new worker for the next request', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'ready' })
    host.transports[0]!.handlers.fatal('계산 워커가 멈췄습니다: boom')
    await expect(a).rejects.toThrow('boom')
    expect(host.transports[0]!.terminated).toBe(true)
    const b = client.run(dataset, [draft('b')], settings)
    expect(host.transports).toHaveLength(2)
    // The new worker has never seen the dataset, so it is sent again.
    expect(host.transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'run'])
    host.reply({ type: 'result', id: 2, run: run('b') })
    await expect(b).resolves.toMatchObject({ status: 'ok' })
  })

  it('replaces the worker after the engine reports a crash, and sends the dataset to the new one', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'error', id: 1, message: '계산 엔진이 비정상 종료했습니다.', fatal: true })
    await expect(a).rejects.toThrow('비정상 종료')
    expect(host.transports[0]!.terminated).toBe(true)
    const b = client.run(dataset, [draft('b')], settings)
    expect(host.transports).toHaveLength(2)
    expect(host.transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'run'])
    host.reply({ type: 'result', id: 2, run: run('b') })
    await expect(b).resolves.toMatchObject({ status: 'ok' })
  })

  it('sends the dataset again after a failed load instead of treating it as delivered', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'error', id: 1, message: '계산에 실패했습니다: 데이터셋을 엔진에 올리지 못했습니다: x', datasetLost: true })
    await expect(a).rejects.toThrow('올리지 못했습니다')
    // Same worker (it is fine), but it holds no dataset.
    expect(host.transports[0]!.terminated).toBe(false)
    const b = client.run(dataset, [draft('b')], settings)
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'run', 'load', 'run'])
    host.reply({ type: 'result', id: 2, run: run('b') })
    await expect(b).resolves.toMatchObject({ status: 'ok' })
  })

  it('keeps the dataset after an ordinary failed run', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'error', id: 1, message: '계산에 실패했습니다: 테스트' })
    await expect(a).rejects.toThrow()
    void client.run(dataset, [draft('b')], settings)
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'run', 'run'])
  })

  it('gives up on a run that never answers and replaces the worker', async () => {
    vi.useFakeTimers()
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory, timeoutMs: 1000 })
    const a = client.run(dataset, [draft('a')], settings)
    const caught = expect(a).rejects.toThrow('끝나지 않아')
    await vi.advanceTimersByTimeAsync(1001)
    await caught
    expect(host.transports[0]!.terminated).toBe(true)
  })

  it('reports a worker that cannot start when there is no fallback', async () => {
    const throwing: TransportFactory = () => {
      throw new Error('blocked')
    }
    const client = new EngineClient({ transport: throwing })
    await expect(client.run(dataset, [draft('a')], settings)).rejects.toThrow('blocked')
  })

  it('rejects what is pending when disposed', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const a = client.run(dataset, [draft('a')], settings)
    client.dispose()
    await expect(a).rejects.toThrow('종료')
  })
})

describe('the in-process fallback', () => {
  it('computes a real comparison with the typed arrays intact', async () => {
    const client = new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
    const outcome = await client.run(dataset, [draft('p')], settings)
    expect(outcome.status).toBe('ok')
    if (outcome.status !== 'ok') return
    expect(outcome.run.results).toHaveLength(1)
    expect(outcome.run.results[0]!.value).toBeInstanceOf(Float64Array)
    expect(outcome.run.results[0]!.finalValue).toBeCloseTo(1100, 9)
  })

  it('takes over when the worker cannot be created, and says so', async () => {
    const throwing: TransportFactory = () => {
      throw new Error('no module workers here')
    }
    const client = new EngineClient({ transport: throwing, fallback: inProcessTransport() })
    expect(client.mode).toBe('worker')
    const outcome = await client.run(dataset, [draft('p')], settings)
    expect(outcome.status).toBe('ok')
    expect(client.mode).toBe('in-process')
  })

  it('takes over when the worker script fails before it ever answered, and reruns the request', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory, fallback: inProcessTransport() })
    const a = client.run(dataset, [draft('p')], settings)
    host.transports[0]!.handlers.fatal('계산 워커를 시작하지 못했습니다.')
    await expect(a).resolves.toMatchObject({ status: 'ok' })
    expect(client.mode).toBe('in-process')
  })

  it('does not hide a crash of a worker that had been running', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory, fallback: inProcessTransport() })
    const first = client.run(dataset, [draft('p')], settings)
    host.reply({ type: 'ready' })
    host.reply({ type: 'result', id: 1, run: run('1') })
    await first
    const second = client.run(dataset, [draft('p')], settings)
    host.transports[0]!.handlers.fatal('crash')
    await expect(second).rejects.toThrow('crash')
    expect(client.mode).toBe('worker')
  })

  it('refuses every later request after the in-process engine crashed, since its wasm module cannot be replaced', async () => {
    const crashing: EngineApi = {
      async load() {},
      compare() {
        throw new EngineCrashedError('trap')
      },
      transferResults: false,
    }
    const client = new EngineClient({ transport: inProcessTransport(() => crashing), mode: 'in-process' })
    await expect(client.run(dataset, [draft('a')], settings)).rejects.toThrow('새로 고쳐')
    await expect(client.run(dataset, [draft('b')], settings)).rejects.toThrow('새로 고쳐')
  })

  it('still replaces a crashed worker with a fresh one', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory, fallback: inProcessTransport() })
    const a = client.run(dataset, [draft('a')], settings)
    host.reply({ type: 'ready' })
    host.reply({ type: 'error', id: 1, message: '비정상 종료', fatal: true })
    await expect(a).rejects.toThrow('비정상 종료')
    const b = client.run(dataset, [draft('b')], settings)
    expect(host.transports).toHaveLength(2)
    host.reply({ type: 'result', id: 2, run: run('b') })
    await expect(b).resolves.toMatchObject({ status: 'ok' })
  })
})

describe('forget', () => {
  it('ends a worker that is idle, so that nothing it was told stays in memory', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const first = client.run(dataset, [draft('p')], settings)
    host.reply({ type: 'result', id: 1, run: run('1') })
    await first
    expect(host.transports[0]!.terminated).toBe(false)
    client.forget()
    expect(host.transports[0]!.terminated).toBe(true)
    // the next request starts another one and hands the dataset over again
    void client.run(dataset, [draft('p')], settings)
    expect(host.transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'run'])
  })
})

describe('cooperative cancellation', () => {
  it('marks stale requests without terminating the worker or reloading the dataset', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const first = client.forecast(dataset, {} as never, { paths: 10, seed: 1 }, 'search')
    const waiting = client.forecast(dataset, {} as never, { paths: 10, seed: 2 }, 'search')
    expect(host.transports[0]!.terminated).toBe(false)
    client.abortChannel('search')
    await expect(waiting).resolves.toEqual({ status: 'stale' })
    expect(host.transports[0]!.terminated).toBe(false)
    host.reply({ type: 'forecasted', id: 1, outcome: { status: 'ok' } as never })
    await expect(first).resolves.toEqual({ status: 'stale' })
    expect(host.transports[0]!.terminated).toBe(false)
    // Next request reuses the exact same worker and does NOT resend the dataset.
    const next = client.forecast(dataset, {} as never, { paths: 10, seed: 3 }, 'search')
    expect(host.transports).toHaveLength(1)
    expect(host.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'forecast', 'forecast'])
    host.reply({ type: 'forecasted', id: 3, outcome: { status: 'ok' } as never })
    await expect(next).resolves.toMatchObject({ status: 'ok' })
  })

  it('does not let a long search for a plan that is gone hold up the next one', async () => {
    vi.useFakeTimers()
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const gone = client.searchShard(dataset, {} as never, { paths: 10, seed: 1 }, 0, 10, 'search')
    client.abortChannel('search')
    const next = client.searchShard(dataset, {} as never, { paths: 10, seed: 2 }, 0, 10, 'search')
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS)
    await expect(gone).resolves.toEqual({ status: 'stale' })
    expect(host.transports[0]!.terminated).toBe(true)
    expect(host.transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'searchShard'])
    host.reply({ type: 'searchSharded', id: 2, outcome: { status: 'ok' } as never })
    await expect(next).resolves.toMatchObject({ status: 'ok' })
  })
})

// A calculation engine that cannot load, or traps while checking, must not be reported as a corrupt data file (and the
// first screen must never hang on its splash). The wasm module is faked here; everything else is the real code.

import { renderToString } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { UnavailableScreen } from '../components/UnavailableScreen'
import { makeDataset } from '../test-support/fixtures'
import { datasetShapeError, EngineUnavailableError } from './datasetCheck'
import { loadData, loadLocalFiles, parseData } from './loadData'
import type { Manifest } from './types'

const wasm = vi.hoisted(() => ({ loadWasm: vi.fn() }))
vi.mock('../engine-client/wasm', () => ({ loadWasm: wasm.loadWasm }))

const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
const dataset = () => makeDataset({ dates, assets: { A: [null, 0.1, 0] } })
const manifest = (): Manifest => ({
  schemaVersion: 1,
  generatedAt: 'x',
  dataThrough: '2020-01-06',
  firstDate: '2020-01-02',
  dataMode: 'local',
  assets: { A: { id: 'A', ticker: 'A', nameKo: '에이', displayName: 'A', index: '', productType: '', expenseRatioPct: 0, inceptionDate: '', provider: '', dataSources: [], selectable: true } },
  assumptions: {},
  overlapReports: [],
  sources: [],
  validation: { passed: true, checkedAt: 'x', checks: [] },
})
const served = (): typeof fetch =>
  (async (input: RequestInfo | URL) => (String(input).endsWith('dataset.json') ? Response.json(dataset()) : Response.json(manifest()))) as typeof fetch
const file = (name: string, value: unknown) => new File([JSON.stringify(value)], name, { type: 'application/json' })

const failingLoad = () => wasm.loadWasm.mockImplementation(() => Promise.reject(new Error('wasm fetch failed')))
const trappingValidate = () => wasm.loadWasm.mockResolvedValue({ validateDataset: () => { throw new WebAssembly.RuntimeError('unreachable') } })

beforeEach(() => {
  wasm.loadWasm.mockReset()
})

describe('an engine that cannot load', () => {
  it('rejects the dataset check with an engine error, not a verdict on the data', async () => {
    failingLoad()
    await expect(datasetShapeError(dataset())).rejects.toBeInstanceOf(EngineUnavailableError)
    await expect(datasetShapeError(dataset())).rejects.toThrow('계산 엔진을 불러오지 못했습니다')
  })

  it('does not load wasm on the main thread when reading served data', async () => {
    failingLoad()
    const validManifest = { ...manifest(), generatedAt: '2020-01-06T09:00:00Z' }
    const validDataset = { ...dataset(), generatedAt: '2020-01-06T09:00:00Z' }
    const validServed: typeof fetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith('dataset.json') ? Response.json(validDataset) : Response.json(validManifest)) as typeof fetch
    const result = await loadData('/d/', validServed)
    expect(result.status).toBe('ready')
    expect(wasm.loadWasm).not.toHaveBeenCalled()
    if (result.status === 'ready') expect(Object.isFrozen(result.data.dataset)).toBe(true)
  })

  it('answers a picked file with an engine error, not a list of problems with the file', async () => {
    failingLoad()
    const result = await loadLocalFiles([file('dataset.json', dataset()), file('manifest.json', manifest())])
    expect('engineError' in result && result.engineError).toContain('계산 엔진을 불러오지 못했습니다')
    expect('problems' in result).toBe(false)
  })

  it('still reports truly broken data as broken when the engine is fine', async () => {
    wasm.loadWasm.mockResolvedValue({ validateDataset: () => '데이터셋 형식이 올바르지 않습니다.' })
    const result = await loadData('/d/', served())
    expect(result.status === 'missing' && result.invalid).toBe(true)
  })
})

describe('a validator that traps', () => {
  it('becomes an engine message in parseData, so the splash cannot hang', async () => {
    trappingValidate()
    await expect(datasetShapeError(dataset())).rejects.toThrow('엔진이 멈췄습니다')
    expect(await parseData(dataset(), manifest())).toEqual({ engineError: expect.stringContaining('엔진이 멈췄습니다') })
    expect(wasm.loadWasm).toHaveBeenCalled()
  })

  it('does not freeze a dataset it could not check', async () => {
    trappingValidate()
    const d = dataset()
    await datasetShapeError(d).catch(() => undefined)
    expect(Object.isFrozen(d)).toBe(false)
  })

  it('answers a picked file with a message and does not reject', async () => {
    trappingValidate()
    const result = await loadLocalFiles([file('dataset.json', dataset()), file('manifest.json', manifest())])
    expect('engineError' in result && result.engineError).toContain('엔진이 멈췄습니다')
  })
})

describe('something unexpected while reading', () => {
  it('comes back as a result from loadData instead of a rejection', async () => {
    const broken = (async () => ({ get ok(): boolean { throw new Error('surprise') } })) as unknown as typeof fetch
    const result = await loadData('/d/', broken)
    expect(result).toMatchObject({ status: 'unavailable', kind: 'unexpected' })
    expect(result.status === 'unavailable' && result.message).toContain('surprise')
  })

  it('comes back as a result from loadLocalFiles instead of a rejection', async () => {
    const bad = { get name(): string { throw new Error('read blew up') } } as unknown as File
    const result = await loadLocalFiles([bad, file('manifest.json', manifest())])
    expect('engineError' in result && result.engineError).toContain('read blew up')
  })
})

describe('UnavailableScreen', () => {
  it('names the engine and offers a reload, without blaming the data', () => {
    const html = renderToString(UnavailableScreen({ kind: 'engine', message: '이유 문구' }))
    expect(html).toContain('계산 엔진을 불러오지 못했습니다')
    expect(html).toContain('새로 고침')
    expect(html).toContain('이유 문구')
    expect(html).not.toContain('믿을 수 없')
  })
})

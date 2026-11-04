import { describe, expect, it } from 'vitest'
import { makeDataset } from '../engine/__tests__/helpers'
import { dataBaseUrl, loadData, loadLocalFiles, manifestError, pairError, parseData } from './loadData'
import type { Manifest } from './types'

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

function fakeFetch(routes: Record<string, () => Response | Promise<Response>>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const route = routes[String(input)]
    if (!route) return new Response('nope', { status: 404 })
    return route()
  }) as typeof fetch
}

describe('dataBaseUrl', () => {
  it('prefers the configured URL and normalizes the slash', () => {
    expect(dataBaseUrl({ VITE_DATA_BASE_URL: 'https://x.test/d', BASE_URL: '/' })).toBe('https://x.test/d/')
    expect(dataBaseUrl({ BASE_URL: '/app/' })).toBe('/app/data/')
    expect(dataBaseUrl({ VITE_DATA_BASE_URL: '  ', BASE_URL: '/' })).toBe('/data/')
  })
})

describe('loadData', () => {
  it('reads both files', async () => {
    const fetcher = fakeFetch({ '/d/dataset.json': () => Response.json(dataset()), '/d/manifest.json': () => Response.json(manifest()) })
    const result = await loadData('/d/', fetcher)
    expect(result.status).toBe('ready')
  })

  it('reports a public build with no data as missing, not as a crash', async () => {
    const result = await loadData('/d/', fakeFetch({}))
    expect(result.status).toBe('missing')
    if (result.status === 'missing') expect(result.problems).toHaveLength(2)
  })

  it('treats a static host answering with index.html as missing', async () => {
    const html = () => new Response('<!doctype html>', { status: 200 })
    const result = await loadData('/d/', fakeFetch({ '/d/dataset.json': html, '/d/manifest.json': html }))
    expect(result.status).toBe('missing')
  })

  it('tells files that failed their checks apart from files that are not there', async () => {
    const absent = await loadData('/d/', fakeFetch({}))
    expect(absent.status === 'missing' && absent.invalid).toBe(false)
    const json = () => new Response('{"schemaVersion":2}', { status: 200 })
    const broken = await loadData('/d/', fakeFetch({ '/d/dataset.json': json, '/d/manifest.json': json }))
    expect(broken.status === 'missing' && broken.invalid).toBe(true)
  })

  it('counts a truncated file as broken, not as absent', async () => {
    const cut = () => new Response('{"schemaVersion":1,"dates":[', { status: 200 })
    const result = await loadData('/d/', fakeFetch({ '/d/dataset.json': cut, '/d/manifest.json': cut }))
    expect(result.status === 'missing' && result.invalid).toBe(true)
    const html = () => new Response('<!doctype html>', { status: 200 })
    const fallback = await loadData('/d/', fakeFetch({ '/d/dataset.json': html, '/d/manifest.json': html }))
    expect(fallback.status === 'missing' && fallback.invalid).toBe(false)
  })

  it('reports a connection lost while reading the body', async () => {
    const dropped = () => ({ ok: true, status: 200, text: async () => { throw new TypeError('network error') } }) as unknown as Response
    const result = await loadData('/d/', fakeFetch({ '/d/dataset.json': dropped, '/d/manifest.json': dropped }))
    expect(result.status === 'missing' && result.invalid).toBe(false)
    if (result.status === 'missing') expect(result.problems).toHaveLength(2)
  })

  it('survives a network failure', async () => {
    const result = await loadData('/d/', (async () => { throw new TypeError('offline') }) as unknown as typeof fetch)
    expect(result.status).toBe('missing')
  })
})

describe('validation', () => {
  it('refuses a dataset the engine would refuse', () => {
    expect('problems' in parseData({ schemaVersion: 2 }, manifest())).toBe(true)
    expect('problems' in parseData(null, manifest())).toBe(true)
    expect('problems' in parseData([], manifest())).toBe(true)
  })

  it('refuses a manifest with missing fields', () => {
    expect(manifestError(null)).not.toBeNull()
    expect(manifestError({ ...manifest(), schemaVersion: 2 })).not.toBeNull()
    expect(manifestError({ ...manifest(), assets: undefined })).not.toBeNull()
    expect(manifestError(manifest())).toBeNull()
  })

  it('refuses a mismatched pair', () => {
    expect(pairError(dataset(), { ...manifest(), dataThrough: '2019-01-01' })).toContain('2019-01-01')
    expect(pairError(dataset(), { ...manifest(), assets: {} })).toContain('A')
    expect(pairError(dataset(), manifest())).toBeNull()
  })
})

describe('loadLocalFiles', () => {
  const file = (name: string, content: unknown) => new File([typeof content === 'string' ? content : JSON.stringify(content)], name)

  it('loads a matching pair and marks where it came from', async () => {
    const result = await loadLocalFiles([file('manifest.json', manifest()), file('dataset.json', dataset())])
    expect('data' in result && result.data.origin).toBe('local-file')
  })

  it('names what is missing or unreadable', async () => {
    const one = await loadLocalFiles([file('dataset.json', dataset())])
    expect('problems' in one && one.problems[0]).toContain('manifest')
    const broken = await loadLocalFiles([file('dataset.json', '{oops'), file('manifest.json', manifest())])
    expect('problems' in broken && broken.problems[0]).toContain('dataset.json')
  })
})

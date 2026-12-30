import { describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import { dataBaseUrl, loadData, loadLocalFiles, manifestError, pairError, parseData } from './loadData'
import type { Manifest } from './types'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06']
const generatedAt = '2020-01-06T09:00:00Z'
const dataset = () => ({ ...makeDataset({ dates, assets: { A: [null, 0.1, 0] } }), generatedAt })
const manifest = (): Manifest => ({
  schemaVersion: 1,
  generatedAt,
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

  it('says of a connection lost while reading the body that the files were not received', async () => {
    const dropped = () => ({ ok: true, status: 200, text: async () => { throw new TypeError('network error') } }) as unknown as Response
    const result = await loadData('/d/', fakeFetch({ '/d/dataset.json': dropped, '/d/manifest.json': dropped }))
    expect(result).toEqual({ status: 'unreached' })
  })

  it('says the same of a network failure and of a server that answers with an error, never that there are no files', async () => {
    expect(await loadData('/d/', (async () => { throw new TypeError('offline') }) as unknown as typeof fetch)).toEqual({ status: 'unreached' })
    const down = () => new Response('', { status: 502 })
    expect(await loadData('/d/', fakeFetch({ '/d/dataset.json': down, '/d/manifest.json': down }))).toEqual({ status: 'unreached' })
    // One file there is not and one not received: whether the data is absent is not known.
    expect(await loadData('/d/', fakeFetch({ '/d/manifest.json': down }))).toEqual({ status: 'unreached' })
  })

  it('keeps a broken file broken when the other was not received', async () => {
    const cut = () => new Response('{"schemaVersion":1,"dates":[', { status: 200 })
    const down = () => new Response('', { status: 502 })
    const result = await loadData('/d/', fakeFetch({ '/d/dataset.json': cut, '/d/manifest.json': down }))
    expect(result.status === 'missing' && result.invalid).toBe(true)
  })

  it('refuses served data when firstDate does not match', async () => {
    const fetcher = fakeFetch({
      '/d/dataset.json': () => Response.json(dataset()),
      '/d/manifest.json': () => Response.json({ ...manifest(), firstDate: '2019-12-31' }),
    })
    const result = await loadData('/d/', fetcher)
    expect(result.status).toBe('missing')
    if (result.status === 'missing') {
      expect(result.invalid).toBe(true)
      expect(result.problems[0]).toContain('2020-01-02')
      expect(result.problems[0]).toContain('2019-12-31')
    }
  })

  it('refuses served data when validation.passed is false and keeps old valid data ready', async () => {
    const failedManifest: Manifest = {
      ...manifest(),
      validation: {
        passed: false,
        checkedAt: generatedAt,
        checks: [{ name: 'returns.range', passed: false, detail: 'bad return' }],
      },
    }
    const failed = await loadData(
      '/d/',
      fakeFetch({
        '/d/dataset.json': () => Response.json(dataset()),
        '/d/manifest.json': () => Response.json(failedManifest),
      }),
    )
    expect(failed.status).toBe('missing')
    if (failed.status === 'missing') {
      expect(failed.invalid).toBe(true)
      expect(failed.problems[0]).toContain('1건 실패')
      expect(failed.problems[0]).toContain('returns.range')
    }

    const oldValid = await loadData(
      '/d/',
      fakeFetch({
        '/d/dataset.json': () => Response.json({ ...dataset(), generatedAt: '2020-01-06T09:00:00Z' }),
        '/d/manifest.json': () => Response.json({ ...manifest(), generatedAt: '2020-01-06T09:00:00Z' }),
      }),
    )
    expect(oldValid.status).toBe('ready')
  })
})

describe('validation', () => {
  it('refuses a dataset the engine would refuse, with the engine\'s own message', async () => {
    const wrongVersion = await parseData({ schemaVersion: 2 }, manifest())
    expect(wrongVersion).toEqual({ problems: [expect.stringContaining('지원하지 않는 schemaVersion입니다: 2')] })
    expect('problems' in (await parseData(null, manifest()))).toBe(true)
    expect('problems' in (await parseData([], manifest()))).toBe(true)
    const badDate = dataset()
    badDate.dates = ['2020-01-02', '2020-02-30', '2020-03-02']
    expect(await parseData(badDate, manifest())).toEqual({ problems: [expect.stringContaining('dates[1]가 올바른 날짜가 아닙니다')] })
    const ragged = dataset()
    ragged.assets.A!.returns.pop()
    expect(await parseData(ragged, manifest())).toEqual({ problems: [expect.stringContaining('A returns 길이')] })
  })

  it('freezes a dataset that passed, so an in-place edit throws instead of being ignored by the engine', async () => {
    const good = dataset()
    const parsed = await parseData(good, manifest())
    expect('data' in parsed).toBe(true)
    expect(Object.isFrozen(good)).toBe(true)
    expect(Object.isFrozen(good.assets.A!.returns)).toBe(true)
    expect(() => {
      good.dates[0] = '1999-01-01'
    }).toThrow()
    const bad = dataset()
    bad.dates = []
    await parseData(bad, manifest())
    expect(Object.isFrozen(bad)).toBe(false)
  })

  it('refuses a manifest with missing fields', () => {
    expect(manifestError(null)).not.toBeNull()
    expect(manifestError({ ...manifest(), schemaVersion: 2 })).not.toBeNull()
    expect(manifestError({ ...manifest(), assets: undefined })).not.toBeNull()
    expect(manifestError(manifest())).toBeNull()
  })

  it('refuses a mismatched pair', () => {
    expect(pairError(dataset(), { ...manifest(), firstDate: '2019-12-31' })).toContain('2019-12-31')
    expect(pairError(dataset(), { ...manifest(), firstDate: '2019-12-31' })).toContain('2020-01-02')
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

  it('still allows an older local pair when both files match and pass validation', async () => {
    const oldGeneratedAt = '2020-01-06T09:00:00Z'
    const result = await loadLocalFiles([
      file('dataset.json', { ...dataset(), generatedAt: oldGeneratedAt }),
      file('manifest.json', { ...manifest(), generatedAt: oldGeneratedAt }),
    ])
    expect('data' in result && result.data.origin).toBe('local-file')
  })

  it('refuses a pair with mismatched generatedAt and names both timestamps', async () => {
    const result = await loadLocalFiles([
      file('dataset.json', { ...dataset(), generatedAt: '2020-01-06T09:00:00Z' }),
      file('manifest.json', { ...manifest(), generatedAt: '2020-01-07T09:00:00Z' }),
    ])
    expect('problems' in result).toBe(true)
    if ('problems' in result) {
      expect(result.problems.some((p) => p.includes('생성 시각') && p.includes('2020-01-06T09:00:00Z') && p.includes('2020-01-07T09:00:00Z'))).toBe(true)
    }
  })

  it('refuses an invalid UTC generatedAt in manifest.json', async () => {
    const result = await loadLocalFiles([
      file('dataset.json', { ...dataset(), generatedAt: 'not-a-timestamp' }),
      file('manifest.json', { ...manifest(), generatedAt: 'not-a-timestamp' }),
    ])
    expect('problems' in result).toBe(true)
    if ('problems' in result) {
      expect(result.problems.some((p) => p.includes('UTC 시각'))).toBe(true)
    }
  })

  it('refuses a pair with mismatched firstDate and names both dates', async () => {
    const result = await loadLocalFiles([
      file('dataset.json', dataset()),
      file('manifest.json', { ...manifest(), firstDate: '2019-12-31' }),
    ])
    expect('problems' in result).toBe(true)
    if ('problems' in result) {
      expect(result.problems.some((p) => p.includes('2020-01-02') && p.includes('2019-12-31'))).toBe(true)
    }
  })

  it('refuses a manifest whose validation.passed is false and reports failing checks', async () => {
    const failedManifest: Manifest = {
      ...manifest(),
      validation: {
        passed: false,
        checkedAt: generatedAt,
        checks: [
          { name: 'ok.check', passed: true, detail: '' },
          { name: 'returns.range', passed: false, detail: 'bad return' },
          { name: 'fx.coverage', passed: false, detail: 'missing fx' },
        ],
      },
    }
    const result = await loadLocalFiles([file('dataset.json', dataset()), file('manifest.json', failedManifest)])
    expect('problems' in result).toBe(true)
    if ('problems' in result) {
      expect(result.problems[0]).toContain('2건 실패')
      expect(result.problems[0]).toContain('returns.range')
      expect(result.problems[0]).toContain('fx.coverage')
    }
    const emptyChecks = await loadLocalFiles([
      file('dataset.json', dataset()),
      file('manifest.json', { ...manifest(), validation: { passed: false, checkedAt: generatedAt, checks: [] } }),
    ])
    expect('problems' in emptyChecks).toBe(true)
    if ('problems' in emptyChecks) {
      expect(emptyChecks.problems[0]).toContain('validation.passed=false')
    }
  })

  it('reports every pair and validation problem together', async () => {
    const result = await loadLocalFiles([
      file('dataset.json', { ...dataset(), generatedAt: '2020-01-06T09:00:00Z' }),
      file('manifest.json', {
        ...manifest(),
        generatedAt: '2020-01-07T09:00:00Z',
        firstDate: '2019-12-31',
        validation: { passed: false, checkedAt: generatedAt, checks: [{ name: 'calendar.sync', passed: false, detail: 'off' }] },
      }),
    ])
    expect('problems' in result).toBe(true)
    if ('problems' in result) {
      expect(result.problems.some((p) => p.includes('calendar.sync'))).toBe(true)
      expect(result.problems.some((p) => p.includes('2019-12-31'))).toBe(true)
      expect(result.problems.some((p) => p.includes('생성 시각'))).toBe(true)
    }
  })

  it('names what is missing or unreadable', async () => {
    const one = await loadLocalFiles([file('dataset.json', dataset())])
    expect('problems' in one && one.problems[0]).toContain('manifest')
    const broken = await loadLocalFiles([file('dataset.json', '{oops'), file('manifest.json', manifest())])
    expect('problems' in broken && broken.problems[0]).toContain('dataset.json')
  })
})

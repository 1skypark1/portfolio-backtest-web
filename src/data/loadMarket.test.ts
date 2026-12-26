import { describe, expect, it } from 'vitest'
import { loadMarket } from './loadMarket'

const answer = (body: string, status = 200): typeof fetch => (() => Promise.resolve(new Response(body, { status }))) as unknown as typeof fetch
const GOOD = {
  schemaVersion: 1,
  generatedAt: '2025-01-03T22:00:00+00:00',
  staleAfterTradingDays: 3,
  assets: [{ id: 'X', name: 'x', group: 'g', currency: 'USD', kind: 'price', annualizationDays: 252, source: { id: 'a:b', label: 'a b' }, dates: ['2025-01-03'], levels: [1], check: { state: 'ok', reasons: [], ran: ['source'] } }],
}

describe('loadMarket', () => {
  it('asks for market.json beside the other data files, and only that', async () => {
    const asked: string[] = []
    const fetcher = ((url: string) => {
      asked.push(url)
      return Promise.resolve(new Response('{}', { status: 404 }))
    }) as unknown as typeof fetch
    await loadMarket('/data/', fetcher)
    expect(asked).toEqual(['/data/market.json'])
  })

  it('reads a good file', async () => {
    const result = await loadMarket('/data/', answer(JSON.stringify(GOOD)))
    expect(result.status).toBe('ready')
  })

  it.each([
    ['a 404', answer('not found', 404)],
    ['a host that answers a missing path with its index page', answer('<!doctype html><html></html>')],
  ])('treats %s as no file', async (_name, fetcher) => {
    expect(await loadMarket('/data/', fetcher)).toEqual({ status: 'empty' })
  })

  it.each([
    ['no connection', (() => Promise.reject(new TypeError('offline'))) as unknown as typeof fetch],
    ['a server error', answer('boom', 500)],
    ['a connection lost on the way', (() => Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(new TypeError('cut')) })) as unknown as typeof fetch],
  ])('says of %s that the file was not received', async (_name, fetcher) => {
    expect(await loadMarket('/data/', fetcher)).toEqual({ status: 'unreached' })
  })

  it.each([
    ['a cut-off file', answer('{"schemaVersion": 1, "assets": [')],
    ['a file of another shape', answer(JSON.stringify({ ...GOOD, schemaVersion: 2 }))],
  ])('says %s could not be used, with a reason', async (_name, fetcher) => {
    const result = await loadMarket('/data/', fetcher)
    expect(result).toEqual({ status: 'unreadable', message: expect.any(String) })
  })
})
